// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Data.Common;
using System.Diagnostics.CodeAnalysis;
using System.Reflection;
using ExpertBridge.Api.Services;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using ExpertBridge.Worker.Consumers;
using ExpertBridge.Worker.PeriodicJobs.NotificationsCleaning;
using ExpertBridge.Worker.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;
using Quartz;
using static ExpertBridge.Tests.Integration.NotificationConsumerTestSupport;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class NotificationSendingPipelineConsumerTests(PostgresFixture database)
{
    [Fact]
    public async Task SaveFailure_EscapesToBrokerWithoutSending()
    {
        var recipient = Guid.NewGuid().ToString("N");
        var hub = new RecordingHub();
        var consumer = Consumer(hub, new FailSave());

        var failure = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            consumer.Consume(Envelope(Guid.NewGuid(), [Item(recipient)])));

        failure.Message.ShouldBe("Fixture: save failed.");
        hub.Attempts.ShouldBeEmpty();
        await using var read = database.CreateContext();
        (await read.Notifications.AnyAsync(n => n.RecipientId == recipient)).ShouldBeFalse();
    }

    [Fact]
    public async Task CancellationBeforeSave_EscapesToBrokerWithoutSending()
    {
        var recipient = Guid.NewGuid().ToString("N");
        var hub = new RecordingHub();
        var consumer = Consumer(hub);

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            consumer.Consume(Envelope(Guid.NewGuid(), [Item(recipient)], new CancellationToken(true))));

        hub.Attempts.ShouldBeEmpty();
        await using var read = database.CreateContext();
        (await read.Notifications.AnyAsync(n => n.RecipientId == recipient)).ShouldBeFalse();
    }

    [Theory]
    [InlineData("missing-id")]
    [InlineData("empty-id")]
    [InlineData("null-list")]
    [InlineData("null-item")]
    [InlineData("empty-recipient")]
    [InlineData("null-message")]
    public async Task InvalidEnvelope_FaultsBeforeSavingAnyItem(string invalid)
    {
        var recipient = Guid.NewGuid().ToString("N");
        var hub = new RecordingHub();
        var consumer = Consumer(hub, new FailSave());
        List<ExpertBridge.Contract.Messages.SendNotificationMessage> items = invalid switch
        {
            "null-list" => null!,
            "null-item" => [Item(recipient), null!],
            "empty-recipient" => [Item(recipient), Item("")],
            "null-message" => [Item(recipient), Item(recipient, null!)],
            _ => [Item(recipient)]
        };
        Guid? id = invalid switch { "missing-id" => null, "empty-id" => Guid.Empty, _ => Guid.NewGuid() };

        await Assert.ThrowsAsync<ArgumentException>(() => consumer.Consume(Envelope(id, items)));

        hub.Attempts.ShouldBeEmpty();
        await using var read = database.CreateContext();
        (await read.Notifications.AnyAsync(n => n.RecipientId == recipient)).ShouldBeFalse();
    }

    [Fact]
    public async Task EmptyEnvelope_IsANoOpWithoutAMessageId()
    {
        var hub = new RecordingHub();
        var interceptor = new FailSave();
        var consumer = Consumer(hub, interceptor);

        await consumer.Consume(Envelope(null, []));

        interceptor.Attempts.ShouldBe(0);
        hub.Attempts.ShouldBeEmpty();
    }

    [Fact]
    public async Task FailingRealtimeRecipient_DoesNotFaultBatchOrSuppressNextRecipient()
    {
        var first = Guid.NewGuid().ToString("N");
        var second = Guid.NewGuid().ToString("N");
        var countsVisibleDuringFanout = new System.Collections.Concurrent.ConcurrentQueue<int>();
        var hub = new RecordingHub(async (recipient, _) =>
        {
            await using var read = database.CreateContext();
            countsVisibleDuringFanout.Enqueue(await read.Notifications.CountAsync(n => n.RecipientId == first || n.RecipientId == second));
            if (recipient == first)
            {
                throw new IOException("Fixture: SignalR failed.");
            }
        });
        var consumer = Consumer(hub);

        await consumer.Consume(Envelope(Guid.NewGuid(), [Item(first), Item(second)]));

        // Recipients are sent concurrently under one deadline, so attempt order is not significant.
        hub.Attempts.Select(a => a.Group).ShouldBe([first, second], ignoreOrder: true);
        countsVisibleDuringFanout.ShouldBe([2, 2]);
        await using var persisted = database.CreateContext();
        var ids = await persisted.Notifications.Where(n => n.RecipientId == first || n.RecipientId == second)
            .ToDictionaryAsync(n => n.RecipientId, n => n.Id);
        hub.Attempts.Select(a => a.Notice.Id).ShouldBe([ids[first], ids[second]], ignoreOrder: true);
        var inbox = await new NotificationsService(persisted).GetAll(InboxUser(first));
        Assert.Single(inbox).Id.ShouldBe(ids[first]);
    }

    [Fact]
    public async Task StalledRealtimeSend_CannotHoldConsumePastTheFanoutDeadline()
    {
        var stalled = Guid.NewGuid().ToString("N");
        var later = new[] { Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N") };
        var never = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var hub = new RecordingHub((recipient, _) => recipient == stalled ? never.Task : Task.CompletedTask);
        var consumer = Consumer(hub, TimeSpan.FromMilliseconds(500));

        var consume = consumer.Consume(Envelope(Guid.NewGuid(), [Item(stalled), Item(later[0]), Item(later[1])]));

        (await Task.WhenAny(consume, Task.Delay(TimeSpan.FromSeconds(5)))).ShouldBe(consume,
            "a stalled backplane send must not hold the delivery slot past the fanout deadline");
        await consume; // The committed batch is acknowledged, not faulted for a realtime timeout.
        hub.Attempts.Select(a => a.Group).ShouldBe([stalled, .. later], ignoreOrder: true);
        await using var read = database.CreateContext();
        (await read.Notifications.CountAsync(n => n.RecipientId == stalled || later.Contains(n.RecipientId))).ShouldBe(3);
    }

    [Fact]
    public async Task OriginalItemOrdinal_DeduplicatesReplayButNotIdenticalSlotsOrIndependentEnvelopes()
    {
        var recipient = Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid();
        var replay = Envelope(id, [Item(recipient), Item(recipient)]);
        var hub = new RecordingHub();

        foreach (var delivery in new[] { replay, replay, Envelope(Guid.NewGuid(), [Item(recipient)]) })
        {
            var consumer = Consumer(hub);
            await consumer.Consume(delivery);
        }

        await using var read = database.CreateContext();
        var rows = await read.Notifications.Where(n => n.RecipientId == recipient).ToListAsync();
        rows.Count.ShouldBe(3);
        hub.Attempts.Select(a => a.Notice.Id).ShouldBe(rows.Select(n => n.Id), ignoreOrder: true);
        (await ReceiptOrdinalsAsync(read, id)).ShouldBe([0, 1]);
    }

    [Fact]
    public async Task DbPoisonInSecondSlot_RollsBackAllClaimsAndInboxRows()
    {
        var recipient = Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid();
        var hub = new RecordingHub();
        var poison = Item(recipient);
        poison.ActionUrl = new string('x', 2001); // Not the optional icon; PostgreSQL must reject it.
        var consumer = Consumer(hub);

        var exception = await Assert.ThrowsAsync<DbUpdateException>(() =>
            consumer.Consume(Envelope(id, [Item(recipient), poison])));

        exception.InnerException.ShouldBeOfType<PostgresException>().SqlState.ShouldBe(PostgresErrorCodes.StringDataRightTruncation);
        hub.Attempts.ShouldBeEmpty();
        await using var read = database.CreateContext();
        (await read.Notifications.AnyAsync(n => n.RecipientId == recipient)).ShouldBeFalse();
        // Unlike a missing relation, a successful inspection of the real table must show zero claims.
        var receiptTable = await read.Database.SqlQuery<bool>($"""
            SELECT to_regclass('public."NotificationDeliveryReceipts"') IS NOT NULL AS "Value"
            """).SingleAsync();
        receiptTable.ShouldBeTrue();
        (await ReceiptOrdinalsAsync(read, id)).ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ConcurrentDuplicate_WaitsThenSkipsCommittedClaimOrTakesOverRolledBackClaim(bool firstRollsBack)
    {
        var recipient = Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid();
        var hub = new RecordingHub();
        var gate = new PauseSave(firstRollsBack);
        var secondApp = $"receipt-race-{id:N}";
        var firstConsumer = Consumer(hub, gate);
        var secondConnection = new NpgsqlConnectionStringBuilder(database.ConnectionString)
            { ApplicationName = secondApp }.ConnectionString;
        var secondConsumer = Consumer(hub, () => CreateContext(secondConnection, false));
        var first = firstConsumer.Consume(Envelope(id, [Item(recipient)]));
        Task? second = null;
        var waited = false;
        try
        {
            await gate.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            second = secondConsumer.Consume(Envelope(id, [Item(recipient)]));
            await using var probe = database.CreateContext();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            while (!second.IsCompleted)
            {
                waited = await probe.Database.SqlQuery<bool>($"""
                    SELECT EXISTS (SELECT FROM pg_stat_activity WHERE application_name = {secondApp}
                        AND wait_event_type = 'Lock' AND query LIKE '%NotificationDeliveryReceipts%') AS "Value"
                    """).SingleAsync(timeout.Token);
                if (waited)
                {
                    break;
                }

                await Task.Delay(20, timeout.Token);
            }
        }
        finally
        {
            gate.Release.TrySetResult();
            if (firstRollsBack)
            {
                await Assert.ThrowsAsync<InvalidOperationException>(() => first);
            }
            else
            {
                await first;
            }

            if (second is not null)
            {
                await second;
            }
        }

        waited.ShouldBeTrue("the overlapping delivery must wait for the other transaction's claim");
        await using var read = database.CreateContext();
        var row = await read.Notifications.SingleAsync(n => n.RecipientId == recipient);
        (await ReceiptOrdinalsAsync(read, id)).ShouldBe([0]);
        Assert.Single(hub.Attempts).Notice.Id.ShouldBe(row.Id);
    }

    [Fact]
    public async Task ProviderRetryAfterRealCommit_DoesNotInsertOrSendAgain()
    {
        var recipient = Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid();
        var hub = new RecordingHub();
        var lostCommit = new LoseFirstCommit();
        var consumer = Consumer(hub, () => CreateContext(database.ConnectionString, true, lostCommit));

        await consumer.Consume(Envelope(id, [Item(recipient), Item(recipient)]));

        lostCommit.LostAcknowledgments.ShouldBe(1);
        await using var read = database.CreateContext();
        (await read.Notifications.CountAsync(n => n.RecipientId == recipient)).ShouldBe(2);
        (await ReceiptOrdinalsAsync(read, id)).ShouldBe([0, 1]);
        hub.Attempts.ShouldBeEmpty();
    }

    [Fact]
    public async Task Replay_PreservesReadStatusAndDoesNotResurrectANoticePurgedByTheRealCleaner()
    {
        var recipient = Guid.NewGuid().ToString("N");
        var id = Guid.NewGuid();
        var hub = new RecordingHub();
        var delivery = Envelope(id, [Item(recipient, "old"), Item(recipient, "newer")]);
        await using var admin = database.CreateContext();
        var consumer = Consumer(hub);
        await consumer.Consume(delivery);

        var old = await admin.Notifications.AsNoTracking().SingleAsync(n => n.RecipientId == recipient && n.Message == "old");
        var newer = await admin.Notifications.AsNoTracking().SingleAsync(n => n.RecipientId == recipient && n.Message == "newer");
        var inbox = new NotificationsService(admin);
        (await inbox.MarkRead(InboxUser(recipient), old.Id)).ShouldBeTrue();
        (await inbox.MarkRead(InboxUser(recipient), newer.Id)).ShouldBeTrue();
        (await admin.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE "Notifications" SET "CreatedAt" =
                CASE WHEN "Id" = {old.Id} THEN now() - interval '121 days' ELSE now() - interval '119 days' END
            WHERE "Id" IN ({old.Id}, {newer.Id})
            """)).ShouldBe(2);

        await consumer.Consume(delivery);

        var originalRows = await admin.Notifications.AsNoTracking().Where(n => n.RecipientId == recipient).ToListAsync();
        originalRows.Select(n => n.Id).ShouldBe([old.Id, newer.Id], ignoreOrder: true);
        originalRows.ShouldAllBe(n => n.IsRead);
        await new NotificationsCleaningPeriodicWorker(NullLogger<NotificationsCleaningPeriodicWorker>.Instance, admin)
            .Execute(DispatchProxy.Create<IJobExecutionContext, CleanerContext>());
        (await admin.Notifications.AnyAsync(n => n.Id == old.Id)).ShouldBeFalse();

        await consumer.Consume(delivery);

        var survivor = await admin.Notifications.AsNoTracking().SingleAsync(n => n.RecipientId == recipient);
        survivor.Id.ShouldBe(newer.Id);
        survivor.IsRead.ShouldBeTrue();
        (await ReceiptOrdinalsAsync(admin, id)).ShouldBe([0, 1]);
        hub.Attempts.Count.ShouldBe(2);
    }

    private static User InboxUser(string profileId) => new()
    {
        Email = "viewer@test.invalid", Username = "viewer", FirstName = "Test", LastName = "Viewer", ProviderId = profileId,
        Profile = new Profile { Id = profileId, Email = "viewer@test.invalid", Username = "viewer" }
    };

    private static Task<List<int>> ReceiptOrdinalsAsync(ExpertBridgeDbContext db, Guid id) =>
        db.Database.SqlQuery<int>($"""
            SELECT "ItemOrdinal" AS "Value" FROM public."NotificationDeliveryReceipts"
            WHERE "BrokerMessageId" = {id} ORDER BY "ItemOrdinal"
            """).ToListAsync();

    private static ExpertBridgeDbContext CreateContext(string connection, bool retry, params IInterceptor[] interceptors) => new(
        new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(connection, o =>
            {
                o.UseVector().MaxBatchSize(1);
                if (retry)
                {
                    o.EnableRetryOnFailure(2, TimeSpan.FromMilliseconds(50), null);
                }
            })
            .AddInterceptors(interceptors).Options);

    private NotificationSendingPipelineConsumer Consumer(RecordingHub hub, params IInterceptor[] interceptors) =>
        Consumer(hub, () => CreateContext(database.ConnectionString, false, interceptors));

    private NotificationSendingPipelineConsumer Consumer(RecordingHub hub, TimeSpan fanoutTimeout) =>
        new(NullLogger<NotificationSendingPipelineConsumer>.Instance,
            new NotificationDeliveryStore(new ContextFactory(() => CreateContext(database.ConnectionString, false))),
            new RecipientRealtimePublisher(hub)) { RealtimeFanoutTimeout = fanoutTimeout };

    private static NotificationSendingPipelineConsumer Consumer(RecordingHub hub, Func<ExpertBridgeDbContext> context) =>
        new(NullLogger<NotificationSendingPipelineConsumer>.Instance,
            new NotificationDeliveryStore(new ContextFactory(context)), new RecipientRealtimePublisher(hub));

    [SuppressMessage("Performance", "CA1812", Justification = "DispatchProxy instantiates this type at runtime.")]
    [SuppressMessage("Performance", "CA1852", Justification = "DispatchProxy subclasses this type at runtime.")]
    internal class CleanerContext : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? method, object?[]? args) => method?.Name == "get_CancellationToken"
            ? CancellationToken.None
            : throw new NotSupportedException(method?.Name);
    }

    private sealed class PauseSave(bool rollBack) : SaveChangesInterceptor
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Entered.TrySetResult();
            await Release.Task.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken);
            return rollBack ? throw new InvalidOperationException("Fixture: winner rolled back.") : result;
        }
    }

    private sealed class LoseFirstCommit : DbTransactionInterceptor
    {
        public int LostAcknowledgments { get; private set; }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            if (LostAcknowledgments == 0)
            {
                LostAcknowledgments++;
                throw new NpgsqlException("Fixture: acknowledgment lost after real COMMIT.", new IOException());
            }

            return Task.CompletedTask;
        }
    }

    private sealed class FailSave : SaveChangesInterceptor
    {
        public int Attempts { get; private set; }

        public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            Attempts++;
            throw new InvalidOperationException("Fixture: save failed.");
        }
    }
}
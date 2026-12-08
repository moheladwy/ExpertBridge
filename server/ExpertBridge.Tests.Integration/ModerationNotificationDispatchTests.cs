using System.Data.Common;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Models;
using ExpertBridge.Worker.Services;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

namespace ExpertBridge.Tests.Integration;

public sealed class ModerationNotificationDispatchTests(PostgresFixture database) : IClassFixture<PostgresFixture>
{
    private static readonly TimeSpan BarrierTimeout = TimeSpan.FromSeconds(10);

    [Fact]
    public async Task CommittedDeleteAppearsInPollingAsAContentFreeNoticeForTheAuthorsProfile()
    {
        var user = NewUser();
        var otherUser = NewUser();
        var audit = NewDeletion();
        await using (var seed = database.CreateContext())
        {
            seed.Users.AddRange(user, otherUser);
            AddIntent(seed, audit, user);
            await seed.SaveChangesAsync();
        }

        var realtime = new RecordingHub();
        Assert.Equal(1, await CreateDispatcher(realtime).DispatchPendingAsync(default));

        await using var verify = database.CreateContext();
        var polling = new NotificationsService(verify);
        var notification = Assert.Single(await polling.GetAll(user));
        Assert.Equal(user.Profile.Id, notification.RecipientId);
        Assert.Equal("Moderation removed one of your posts.", notification.Message);
        Assert.Equal(audit.OccurredAt, notification.CreatedAt);
        Assert.Null(notification.ActionUrl);
        Assert.Null(notification.IconUrl);
        Assert.Null(notification.IconActionUrl);
        Assert.Empty(await polling.GetAll(otherUser));
        var sent = Assert.Single(realtime.Attempts);
        Assert.Equal(user.Profile.Id, sent.Group);
        Assert.Equal(notification.Id, sent.Notification.Id);
        Assert.Equal(notification.RecipientId, sent.Notification.RecipientId);
        Assert.Equal(notification.Message, sent.Notification.Message);
        Assert.Equal(notification.CreatedAt, sent.Notification.CreatedAt);
        Assert.Null(sent.Notification.ActionUrl);
        Assert.Null(sent.Notification.IconUrl);
        Assert.Null(sent.Notification.IconActionUrl);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, "posts")]
    [InlineData(ContentDeletionTargetKind.Comment, "comments")]
    public async Task SupersededDeleteAndRestoreStillDescribeHistoricalEvents(ContentDeletionTargetKind kind, string noun)
    {
        var user = NewUser();
        var post = new Post
        {
            Title = "PRIVATE TITLE", Content = "PRIVATE BODY", Author = user.Profile, AuthorId = user.Profile.Id
        };
        var comment = new Comment
        {
            Content = "PRIVATE COMMENT", Author = user.Profile, AuthorId = user.Profile.Id, Post = post
        };
        await using (var seed = database.CreateContext())
        {
            seed.Users.Add(user);
            seed.Comments.Add(comment);
            await seed.SaveChangesAsync();
        }

        var id = kind == ContentDeletionTargetKind.Post ? post.Id : comment.Id;
        var generation = kind == ContentDeletionTargetKind.Post ? post.ModerationGeneration : comment.ModerationGeneration;
        var command = new ModerationContentCommand(new ContextFactory(database.ConnectionString, []), new SqlModerationMediaGate());
        var moderator = TrustedModerationActor.FromAuthorizedAdmin("internal-moderator");
        var initial = await command.DeleteAsync(kind, id, generation, TrustedModerationActor.FromConfiguredAi("internal-ai"),
            "ai-policy", Guid.NewGuid());
        Assert.Equal(ModerationContentStatus.Applied, initial.Status);
        var restore = await command.RestoreAsync(kind, id, initial.EventId!.Value, moderator, "appeal-approved", Guid.NewGuid());
        Assert.Equal(ModerationContentStatus.Applied, restore.Status);
        var second = await command.DeleteAsync(kind, id, generation + 1, moderator, "re-reviewed", Guid.NewGuid());
        Assert.Equal(ModerationContentStatus.Applied, second.Status);

        var hub = new RecordingHub();
        Assert.Equal(3, await CreateDispatcher(hub).DispatchPendingAsync(default));
        await using var verify = database.CreateContext();
        var notices = (await new NotificationsService(verify).GetAll(user)).OrderBy(n => n.CreatedAt).ToArray();
        Assert.Equal(new[]
        {
            $"Moderation removed one of your {noun}.", $"Moderation restored one of your {noun}.",
            $"Moderation removed one of your {noun}."
        }, notices.Select(n => n.Message));
        Assert.Equal(3, notices.Select(n => n.Id).Distinct().Count());
        Assert.All(notices, n =>
        {
            Assert.Null(n.ActionUrl);
            Assert.Null(n.IconUrl);
            Assert.Null(n.IconActionUrl);
        });
        Assert.Equal(notices.Select(n => n.Id), hub.Attempts.Select(a => a.Notification.Id));
    }

    [Fact]
    public async Task RolledBackAndNonModerationIntentsAreNotPublished()
    {
        var user = NewUser();
        var hub = new RecordingHub();
        await using var seed = database.CreateContext();
        seed.Users.Add(user);
        AddIntent(seed, NewDeletion(actor: ContentDeletionActorType.User), user);
        await seed.SaveChangesAsync();
        await using var tx = await seed.Database.BeginTransactionAsync();
        AddIntent(seed, NewDeletion(), user);
        await seed.SaveChangesAsync();
        Assert.Equal(0, await CreateDispatcher(hub).DispatchPendingAsync(default));
        await tx.RollbackAsync();
        Assert.Equal(0, await CreateDispatcher(hub).DispatchPendingAsync(default));

        await using var verify = database.CreateContext();
        Assert.Empty(await new NotificationsService(verify).GetAll(user));
        Assert.Empty(hub.Attempts);
    }

    [Fact]
    public async Task RealtimeFailureLeavesPollingAvailableAndRetriesTheSameNotificationId()
    {
        var (user, audit) = await SeedOneAsync();
        var clock = new ManualClock();
        var failed = new RecordingHub(() => Task.FromException(new IOException("Backplane did not acknowledge the send.")));
        Assert.Equal(1, await CreateDispatcher(failed, clock).DispatchPendingAsync(default));
        var first = Assert.Single(failed.Attempts).Notification;

        await using (var verify = database.CreateContext())
        {
            var polling = new NotificationsService(verify);
            Assert.Equal(first.Id, Assert.Single(await polling.GetAll(user)).Id);
            Assert.Null((await ReadDeliveryAsync(verify, audit)).CompletedAt);
            Assert.True(await polling.MarkRead(user, first.Id));
        }

        var retry = new RecordingHub();
        var dispatcher = CreateDispatcher(retry, clock);
        Assert.Equal(0, await dispatcher.DispatchPendingAsync(default));
        clock.AdvanceLease();
        Assert.Equal(1, await dispatcher.DispatchPendingAsync(default));
        Assert.Equal(0, await dispatcher.DispatchPendingAsync(default));
        Assert.Equal(first.Id, Assert.Single(retry.Attempts).Notification.Id);
        Assert.True(Assert.Single(retry.Attempts).Notification.IsRead);
        await using var persisted = database.CreateContext();
        Assert.Equal(first.Id, Assert.Single(await new NotificationsService(persisted).GetAll(user)).Id);
        var completed = await ReadDeliveryAsync(persisted, audit);
        Assert.NotNull(completed.CompletedAt);
        Assert.Null(completed.RetryAfter);
        Assert.Null(completed.LeaseToken);

        // A second insert for the exact logical delivery is rejected by PostgreSQL, not just by worker logic.
        persisted.ModerationNotificationDeliveries.Add(new ModerationNotificationDelivery
        {
            AuditEventId = audit.Id, RecipientUserId = user.Id, Kind = ModerationNotificationKind.Removed,
            CompletedAt = clock.GetUtcNow().UtcDateTime
        });
        var duplicate = await Assert.ThrowsAsync<DbUpdateException>(() => persisted.SaveChangesAsync());
        Assert.Equal(PostgresErrorCodes.UniqueViolation, Assert.IsType<PostgresException>(duplicate.InnerException).SqlState);
    }

    [Fact]
    public async Task CancellationDuringTransportLeavesAClaimThatCanBeRetried()
    {
        var (user, audit) = await SeedOneAsync();
        var clock = new ManualClock();
        var entered = NewBarrier();
        var release = NewBarrier();
        var hub = new RecordingHub(() => { entered.TrySetResult(); return release.Task; });
        using var cts = new CancellationTokenSource();
        var run = CreateDispatcher(hub, clock).DispatchPendingAsync(cts.Token);
        try
        {
            await entered.Task.WaitAsync(BarrierTimeout);
            await using var verify = database.CreateContext();
            Assert.Single(await new NotificationsService(verify).GetAll(user));
            await cts.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run);
            Assert.Null((await ReadDeliveryAsync(verify, audit)).CompletedAt);
        }
        finally
        {
            release.TrySetResult();
        }

        clock.AdvanceLease();
        var retry = new RecordingHub();
        Assert.Equal(1, await CreateDispatcher(retry, clock).DispatchPendingAsync(default));
        Assert.Equal(Assert.Single(hub.Attempts).Notification.Id, Assert.Single(retry.Attempts).Notification.Id);
    }

    [Fact]
    public async Task AnotherDispatcherSkipsTheLockedIntentAndDoesNotPublishAnActiveLease()
    {
        var (user, _) = await SeedOneAsync();
        var locked = new PauseBeforeInboxInsert();
        var sendEntered = NewBarrier();
        var finishSend = NewBarrier();
        var firstHub = new RecordingHub(() => { sendEntered.TrySetResult(); return finishSend.Task; });
        var first = CreateDispatcher(firstHub, null, locked).DispatchPendingAsync(default);
        var otherHub = new RecordingHub();
        try
        {
            await locked.Entered.Task.WaitAsync(BarrierTimeout);
            var other = CreateDispatcher(otherHub);
            Assert.Equal(0, await other.DispatchPendingAsync(default).WaitAsync(BarrierTimeout));
            await using var verify = database.CreateContext();
            Assert.Empty(await new NotificationsService(verify).GetAll(user));

            locked.Release.TrySetResult();
            await sendEntered.Task.WaitAsync(BarrierTimeout);
            Assert.Single(await new NotificationsService(verify).GetAll(user));
            Assert.Equal(0, await other.DispatchPendingAsync(default));
            Assert.Empty(otherHub.Attempts);
        }
        finally
        {
            locked.Release.TrySetResult();
            finishSend.TrySetResult();
            await first.WaitAsync(BarrierTimeout);
        }

        Assert.Equal(1, await first);
        Assert.Single(firstHub.Attempts);
    }

    [Fact]
    public async Task ExpiredLeaseCannotAcknowledgeAReplacementAttempt()
    {
        var (user, audit) = await SeedOneAsync();
        var clock = new ManualClock();
        var entered = NewBarrier();
        var release = NewBarrier();
        var oldHub = new RecordingHub(() => { entered.TrySetResult(); return release.Task; });
        var old = CreateDispatcher(oldHub, clock).DispatchPendingAsync(default);
        var replacementEntered = NewBarrier();
        var replacementRelease = NewBarrier();
        var replacementHub = new RecordingHub(() => { replacementEntered.TrySetResult(); return replacementRelease.Task; });
        Task<int>? replacement = null;
        try
        {
            await entered.Task.WaitAsync(BarrierTimeout);
            await using var verify = database.CreateContext();
            var oldLease = (await ReadDeliveryAsync(verify, audit)).LeaseToken;
            clock.AdvanceLease();
            replacement = CreateDispatcher(replacementHub, clock).DispatchPendingAsync(default);
            await replacementEntered.Task.WaitAsync(BarrierTimeout);
            var replacementLease = (await ReadDeliveryAsync(verify, audit)).LeaseToken;
            Assert.NotNull(replacementLease);
            Assert.NotEqual(oldLease, replacementLease);

            release.TrySetResult();
            Assert.Equal(1, await old.WaitAsync(BarrierTimeout));
            var pending = await ReadDeliveryAsync(verify, audit);
            Assert.Null(pending.CompletedAt);
            Assert.Equal(replacementLease, pending.LeaseToken);
            var row = Assert.Single(await new NotificationsService(verify).GetAll(user));
            Assert.Equal(row.Id, Assert.Single(oldHub.Attempts).Notification.Id);
            Assert.Equal(row.Id, Assert.Single(replacementHub.Attempts).Notification.Id);
        }
        finally
        {
            release.TrySetResult();
            replacementRelease.TrySetResult();
            await old.WaitAsync(BarrierTimeout);
            if (replacement is not null) await replacement.WaitAsync(BarrierTimeout);
        }
    }

    [Fact]
    public async Task FailureBeforePostgresCommitRollsBackTheInboxRowAndClaim()
    {
        var (user, audit) = await SeedOneAsync();
        var interceptor = new RejectCommit();
        var hub = new RecordingHub();
        await Assert.ThrowsAsync<InvalidOperationException>(
            () => CreateDispatcher(hub, null, interceptor).DispatchPendingAsync(default));
        Assert.True(interceptor.AttemptedCommit);
        await using var verify = database.CreateContext();
        Assert.Empty(await new NotificationsService(verify).GetAll(user));
        Assert.False(await verify.ModerationNotificationDeliveries.AnyAsync(d => d.AuditEventId == audit.Id));
        Assert.Empty(hub.Attempts);

        Assert.Equal(1, await CreateDispatcher(hub).DispatchPendingAsync(default));
        Assert.Single(await new NotificationsService(verify).GetAll(user));
        Assert.Single(hub.Attempts);
    }

    [Fact]
    public async Task AmbiguousPostgresCommitStillLeavesOneRecoverableInboxRow()
    {
        var (user, audit) = await SeedOneAsync();
        var clock = new ManualClock();
        var interceptor = new LoseCommitAcknowledgment();
        var hub = new RecordingHub();
        Assert.Equal(0, await CreateDispatcher(hub, clock, interceptor).DispatchPendingAsync(default));
        Assert.Equal(1, interceptor.LostAcknowledgments);
        Assert.Empty(hub.Attempts);
        await using var verify = database.CreateContext();
        var row = Assert.Single(await new NotificationsService(verify).GetAll(user));
        Assert.Null((await ReadDeliveryAsync(verify, audit)).CompletedAt);

        clock.AdvanceLease();
        Assert.Equal(1, await CreateDispatcher(hub, clock).DispatchPendingAsync(default));
        Assert.Equal(row.Id, Assert.Single(hub.Attempts).Notification.Id);
        Assert.Equal(row.Id, Assert.Single(await new NotificationsService(verify).GetAll(user)).Id);
    }

    private static TaskCompletionSource NewBarrier() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    private async Task<(User User, ContentDeletionAuditEvent Audit)> SeedOneAsync()
    {
        var user = NewUser();
        var audit = NewDeletion();
        await using var seed = database.CreateContext();
        seed.Users.Add(user);
        AddIntent(seed, audit, user);
        await seed.SaveChangesAsync();
        return (user, audit);
    }

    private static Task<ModerationNotificationDelivery> ReadDeliveryAsync(ExpertBridgeDbContext db,
        ContentDeletionAuditEvent audit) =>
        db.ModerationNotificationDeliveries.AsNoTracking().SingleAsync(d => d.AuditEventId == audit.Id);

    private ModerationNotificationDispatcher CreateDispatcher(RecordingHub hub, TimeProvider? clock = null,
        params IInterceptor[] interceptors) =>
        new(new ContextFactory(database.ConnectionString, interceptors), new RecipientRealtimePublisher(hub),
            clock ?? TimeProvider.System, NullLogger<ModerationNotificationDispatcher>.Instance);

    private sealed class ContextFactory(string connectionString, IInterceptor[] interceptors)
        : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => new(new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(connectionString, o => o.UseVector().EnableRetryOnFailure())
            .AddInterceptors(interceptors).Options);
    }

    private sealed class ManualClock : TimeProvider
    {
        private DateTimeOffset _now = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => _now;
        public void AdvanceLease() => _now = _now.AddMinutes(3);
    }

    private sealed class PauseBeforeInboxInsert : DbCommandInterceptor
    {
        public TaskCompletionSource Entered { get; } = NewBarrier();
        public TaskCompletionSource Release { get; } = NewBarrier();

        public override async ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.StartsWith("INSERT INTO \"Notifications\"", StringComparison.Ordinal))
            {
                Entered.TrySetResult();
                await Release.Task.WaitAsync(cancellationToken);
            }
            return result;
        }
    }

    private sealed class LoseCommitAcknowledgment : DbTransactionInterceptor
    {
        public int LostAcknowledgments { get; private set; }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            LostAcknowledgments++;
            throw new NpgsqlException("Fixture: acknowledgment lost after real COMMIT.", new IOException());
        }
    }

    private sealed class RejectCommit : DbTransactionInterceptor
    {
        public bool AttemptedCommit { get; private set; }

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            AttemptedCommit = true;
            throw new InvalidOperationException("Fixture: failure before COMMIT.");
        }
    }

    private sealed class RecordingHub(Func<Task>? send = null) :
        IHubContext<NotificationsHub, INotificationClient>, IHubClients<INotificationClient>
    {
        public List<(string Group, NotificationResponse Notification)> Attempts { get; } = [];

        IHubClients<INotificationClient> IHubContext<NotificationsHub, INotificationClient>.Clients => this;
        IGroupManager IHubContext<NotificationsHub, INotificationClient>.Groups => throw new NotSupportedException();

        public INotificationClient Group(string groupName) => new GroupClient(this, groupName);
        public INotificationClient All => throw new NotSupportedException();
        public INotificationClient AllExcept(IReadOnlyList<string> excludedConnectionIds) => throw new NotSupportedException();
        public INotificationClient Client(string connectionId) => throw new NotSupportedException();
        public INotificationClient Clients(IReadOnlyList<string> connectionIds) => throw new NotSupportedException();
        public INotificationClient Groups(IReadOnlyList<string> groupNames) => throw new NotSupportedException();
        public INotificationClient GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) =>
            throw new NotSupportedException();
        public INotificationClient User(string userId) => throw new NotSupportedException();
        public INotificationClient Users(IReadOnlyList<string> userIds) => throw new NotSupportedException();

        private Task ReceiveAsync(string groupName, NotificationResponse notification)
        {
            Attempts.Add((groupName, notification));
            return send?.Invoke() ?? Task.CompletedTask;
        }

        private sealed class GroupClient(RecordingHub hub, string groupName) : INotificationClient
        {
            public Task ReceiveNotification(NotificationResponse notification) => hub.ReceiveAsync(groupName, notification);
            public Task ReceiveMessage(Message message) => throw new NotSupportedException();
        }
    }

    private static void AddIntent(ExpertBridgeDbContext db, ContentDeletionAuditEvent audit, User user,
        long generation = 1)
    {
        db.ContentDeletionAuditEvents.Add(audit);
        db.ModerationTransitionIntents.Add(new ModerationTransitionIntent
        {
            AuditEventId = audit.Id, RecipientUserId = user.Id, ObservedGeneration = generation
        });
    }

    private static ContentDeletionAuditEvent NewDeletion(ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post,
        ContentDeletionActorType actor = ContentDeletionActorType.Ai) => new()
    {
        Id = Guid.NewGuid(), OperationId = Guid.NewGuid(), TargetKind = kind,
        TargetId = $"hidden-target-{Guid.NewGuid():N}", Action = ContentDeletionAction.Delete,
        ActorType = actor, ActorId = "internal-actor", Reason = "sensitive text https://storage.invalid/private",
        // PostgreSQL round-trips microseconds; use a fixed second to check the event timestamp exactly.
        OccurredAt = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc)
    };

    private static User NewUser()
    {
        var prefix = Guid.NewGuid().ToString("N");
        return new User
        {
            Id = $"{prefix}-user", ProviderId = $"{prefix}-provider", Email = $"{prefix}@test.invalid",
            Username = prefix, FirstName = "Notification", LastName = "Fixture",
            Profile = new Profile
            {
                Id = $"{prefix}-profile", Email = $"{prefix}@test.invalid", Username = prefix,
                FirstName = "Notification", LastName = "Fixture"
            }
        };
    }
}

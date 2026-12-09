// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Collections.Concurrent;
using System.Text.Json;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Extensions.MessageBroker;
using ExpertBridge.Notifications;
using ExpertBridge.Worker.Consumers;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using RabbitMQ.Client;
using RabbitMQ.Client.Exceptions;
using Testcontainers.RabbitMq;
using static ExpertBridge.Tests.Integration.NotificationConsumerTestSupport;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class NotificationBrokerDeliveryTests(PostgresFixture database)
{
    private const string QueueName = "notification-sending-pipeline";
    private const string ErrorQueue = QueueName + "_error";
    private const string Username = "notification-test";
    // Generated per run: the disposable broker container never needs a stable secret.
    private static readonly string Password = Guid.NewGuid().ToString("N");

    [Fact]
    public async Task ProductionEndpoint_RetriesTwiceThenDeadLettersTheOriginalReplayableEnvelope()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(2));
        var ct = timeout.Token;
        await using var rabbit = CreateRabbit();
        await rabbit.StartAsync(ct);
        var alwaysFails = Guid.NewGuid().ToString("N");
        var secondSlot = Guid.NewGuid().ToString("N");
        var failsOnce = Guid.NewGuid().ToString("N");
        var healthy = Guid.NewGuid().ToString("N");
        var failureBudget = new ConcurrentDictionary<string, int>(new Dictionary<string, int>
        {
            [alwaysFails] = int.MaxValue, [failsOnce] = 1
        });
        var probe = new SaveProbe((recipient, attempt, _) =>
        {
            if (failureBudget.TryGetValue(recipient, out var budget) && attempt <= budget)
            {
                throw new InvalidOperationException("Fixture: notification write rejected.");
            }

            return Task.CompletedTask;
        });
        var hub = new RecordingHub();
        var otherAttempts = 0;
        using var bus = await StartWorkerAsync(rabbit, probe, hub, ct, () => Interlocked.Increment(ref otherAttempts));
        var publisher = bus.Services.GetRequiredService<IBus>();
        await using var connection = await OpenRabbitAsync(rabbit, ct);
        await using var queue = await connection.CreateChannelAsync(cancellationToken: ct);
        (await queue.QueueDeclarePassiveAsync(QueueName, ct)).ConsumerCount.ShouldBe(1u);

        var failedId = await PublishAsync(publisher, [Item(alwaysFails, "first"), Item(secondSlot, "second")], ct);
        var dead = await TakeErrorAsync(connection, ct);
        probe.Attempts.GetValueOrDefault(alwaysFails).ShouldBe(3);
        dead.MessageCount.ShouldBe(0u);
        dead.BasicProperties.Headers.ShouldNotBeNull();
        dead.BasicProperties.Headers.ShouldContainKey(MessageHeaders.FaultExceptionType);
        using var body = JsonDocument.Parse(dead.Body);
        body.RootElement.GetProperty("messageId").GetGuid().ShouldBe(failedId);
        body.RootElement.GetProperty("message").GetProperty("notifications").EnumerateArray()
            .Select(item => (item.GetProperty("recipientId").GetString(), item.GetProperty("message").GetString()))
            .ShouldBe([(alwaysFails, "first"), (secondSlot, "second")]);
        await using (var read = database.CreateContext())
        {
            (await read.Notifications.AnyAsync(n => n.RecipientId == alwaysFails || n.RecipientId == secondSlot, ct)).ShouldBeFalse();
        }
        hub.Attempts.ShouldBeEmpty();

        // The empty-recipient item faults before any DB save and traverses the same broker error route.
        var malformedId = await PublishAsync(publisher, [Item("")], ct);
        var malformed = await TakeErrorAsync(connection, ct);
        using var malformedBody = JsonDocument.Parse(malformed.Body);
        malformedBody.RootElement.GetProperty("messageId").GetGuid().ShouldBe(malformedId);
        malformed.BasicProperties.Headers.ShouldNotBeNull();
        Convert.ToInt32(malformed.BasicProperties.Headers[MessageHeaders.FaultRetryCount],
            System.Globalization.CultureInfo.InvariantCulture).ShouldBe(2);

        // Republishing original Rabbit bytes, not a new MassTransit Publish, keeps MessageId and order.
        failureBudget.TryRemove(alwaysFails, out _).ShouldBeTrue();
        await queue.BasicPublishAsync(QueueName, "", true, new BasicProperties(dead.BasicProperties), dead.Body, ct);
        await WaitUntilAsync(() => hub.Attempts.Any(a => a.Group == secondSlot), ct);
        (await PublishAsync(publisher, [Item(failsOnce)], ct)).ShouldNotBe(failedId);
        await WaitUntilAsync(() => hub.Attempts.Any(a => a.Group == failsOnce), ct);
        probe.Attempts.GetValueOrDefault(failsOnce).ShouldBe(2);
        await PublishAsync(publisher, [Item(healthy)], ct);
        await WaitUntilAsync(() => hub.Attempts.Any(a => a.Group == healthy), ct);

        await using var persisted = database.CreateContext();
        var recipients = new[] { alwaysFails, secondSlot, failsOnce, healthy };
        var rows = await persisted.Notifications.Where(n => recipients.Contains(n.RecipientId)).ToListAsync(ct);
        rows.Select(n => n.RecipientId).ShouldBe(recipients, ignoreOrder: true);
        hub.Attempts.Select(a => a.Notice.Id).ShouldBe(rows.Select(n => n.Id), ignoreOrder: true);
        probe.Attempts.GetValueOrDefault(alwaysFails).ShouldBe(4);
        (await queue.QueueDeclarePassiveAsync(ErrorQueue, ct)).MessageCount.ShouldBe(0u);

        // The preexisting retry behavior of other Worker endpoints must not change.
        await publisher.Publish(new UserInterestsUpdatedMessage { UserProfileId = healthy }, ct);
        await TakeErrorAsync(connection, ct, "user-interests-updated_error");
        Volatile.Read(ref otherAttempts).ShouldBe(3);
    }

    [Fact]
    public async Task ProductionEndpoint_PreservesTwoConcurrentDeliveries()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(2));
        var ct = timeout.Token;
        await using var rabbit = CreateRabbit();
        await rabbit.StartAsync(ct);
        var all = Enumerable.Range(0, 3).Select(_ => Guid.NewGuid().ToString("N")).ToArray();
        var entered = all.ToDictionary(r => r, _ => new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));
        var release = all.ToDictionary(r => r, _ => new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));
        var events = new ConcurrentQueue<string>();
        var gate = new object();
        var active = 0;
        var maxActive = 0;
        var probe = new SaveProbe(async (recipient, _, token) =>
        {
            lock (gate)
            {
                active++;
                maxActive = Math.Max(maxActive, active);
                events.Enqueue($"enter:{recipient}");
            }
            entered[recipient].TrySetResult();
            try
            {
                await release[recipient].Task.WaitAsync(token);
            }
            finally
            {
                lock (gate)
                {
                    active--;
                    events.Enqueue($"exit:{recipient}");
                }
            }
        });
        var hub = new RecordingHub();
        using var bus = await StartWorkerAsync(rabbit, probe, hub, ct);
        var publisher = bus.Services.GetRequiredService<IBus>();
        try
        {
            // The effective limit on the real endpoint, read from MassTransit's own probe of the running bus.
            using (var probed = JsonSerializer.SerializeToDocument(publisher.GetProbeResult(ct).Results))
            {
                var endpoint = probed.RootElement.GetProperty("bus").GetProperty("host").GetProperty("receiveEndpoint")
                    .EnumerateArray().Single(e => e.GetProperty("name").GetString() == QueueName);
                endpoint.GetProperty("receiveTransport").GetProperty("concurrentMessageLimit").GetInt32().ShouldBe(2);
            }

            await PublishAsync(publisher, [Item(all[0])], ct);
            await PublishAsync(publisher, [Item(all[1])], ct);
            await Task.WhenAll(entered[all[0]].Task, entered[all[1]].Task).WaitAsync(TimeSpan.FromSeconds(15), ct);
            await PublishAsync(publisher, [Item(all[2])], ct);
            var firstHeld = events.TryPeek(out var first) ? first["enter:".Length..] : throw new InvalidOperationException();

            // Releasing exactly one held delivery is what admits the third; the other stays held throughout.
            release[firstHeld].TrySetResult();
            await entered[all[2]].Task.WaitAsync(TimeSpan.FromSeconds(15), ct);
            var log = events.ToArray();
            Array.IndexOf(log, $"enter:{all[2]}").ShouldBeGreaterThan(Array.IndexOf(log, $"exit:{firstHeld}"),
                "the third delivery must start only after one of the two held deliveries finished");
            maxActive.ShouldBe(2);
        }
        finally
        {
            foreach (var gateToRelease in release.Values)
            {
                gateToRelease.TrySetResult();
            }
        }
        await WaitUntilAsync(() => hub.Attempts.Count == 3, ct);
        hub.Attempts.Select(a => a.Group).ShouldBe(all, ignoreOrder: true);
        maxActive.ShouldBe(2);
        await using var persisted = database.CreateContext();
        (await persisted.Notifications.CountAsync(n => all.Contains(n.RecipientId), ct)).ShouldBe(3);
    }

    private static RabbitMqContainer CreateRabbit() => new RabbitMqBuilder("rabbitmq:4-management")
        .WithUsername(Username).WithPassword(Password).Build();

    private async Task<IHost> StartWorkerAsync(RabbitMqContainer rabbit, SaveProbe probe, RecordingHub hub,
        CancellationToken ct, Action? observeOtherEndpoint = null)
    {
        var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings
        {
            EnvironmentName = "Testing", DisableDefaults = true
        });
        var uri = new Uri(rabbit.GetConnectionString());
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["MessageBroker:Host"] = new UriBuilder(uri) { UserName = "", Password = "" }.Uri.ToString(),
            ["MessageBroker:Username"] = Username, ["MessageBroker:Password"] = Password
        });
        builder.Services.AddOptions<MassTransitHostOptions>().Configure(o => o.WaitUntilStarted = true);
        builder.Services.AddDbContextFactory<ExpertBridgeDbContext>(options => options
            .UseNpgsql(database.ConnectionString, o => o.UseVector()) // Deliberately disable provider retries.
            .AddInterceptors(probe));
        builder.Services.AddSingleton<IHubContext<NotificationsHub, INotificationClient>>(hub);
        builder.Services.AddScoped<NotificationDeliveryStore>();
        builder.Services.AddScoped<RecipientRealtimePublisher>();
        if (observeOtherEndpoint is not null)
        {
            // Fail DI activation on a different production endpoint, without invoking external AI services.
            builder.Services.AddScoped<UserInterestsUpdatedConsumer>(_ =>
            {
                observeOtherEndpoint();
                throw new InvalidOperationException("Fixture: unrelated consumer activation failed.");
            });
        }
        builder.RegisterMessageBroker(typeof(NotificationSendingPipelineConsumer).Assembly);
        var host = builder.Build();
        try
        {
            await host.StartAsync(ct);
            return host;
        }
        catch
        {
            host.Dispose();
            throw;
        }
    }

    private static async Task<Guid> PublishAsync(IPublishEndpoint publisher, List<SendNotificationMessage> items,
        CancellationToken ct)
    {
        Guid? generated = null;
        await publisher.Publish(new SendNotificationsRequestMessage { Notifications = items }, c => generated = c.MessageId, ct);
        generated.ShouldNotBeNull();
        generated.Value.ShouldNotBe(Guid.Empty);
        return generated.Value;
    }

    private static Task<IConnection> OpenRabbitAsync(RabbitMqContainer rabbit, CancellationToken ct) =>
        new ConnectionFactory { Uri = new Uri(rabbit.GetConnectionString()) }.CreateConnectionAsync(ct);

    private static async Task<BasicGetResult> TakeErrorAsync(IConnection connection, CancellationToken ct,
        string errorQueue = ErrorQueue)
    {
        using var poll = CancellationTokenSource.CreateLinkedTokenSource(ct);
        poll.CancelAfter(TimeSpan.FromSeconds(15));
        while (true)
        {
            await using var channel = await connection.CreateChannelAsync(cancellationToken: poll.Token);
            try
            {
                if (await channel.BasicGetAsync(errorQueue, autoAck: true, cancellationToken: poll.Token) is { } result)
                {
                    return result;
                }
            }
            catch (OperationInterruptedException e) when (e.ShutdownReason?.ReplyCode == 404)
            {
                // The actual error transport creates this queue on the first terminal failure.
            }
            await Task.Delay(50, poll.Token);
        }
    }

    private static async Task WaitUntilAsync(Func<bool> ready, CancellationToken ct)
    {
        using var poll = CancellationTokenSource.CreateLinkedTokenSource(ct);
        poll.CancelAfter(TimeSpan.FromSeconds(15));
        while (!ready())
        {
            await Task.Delay(25, poll.Token);
        }
    }

    private sealed class SaveProbe(Func<string, int, CancellationToken, Task> observe) : SaveChangesInterceptor
    {
        public ConcurrentDictionary<string, int> Attempts { get; } = new();

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var recipient = eventData.Context!.ChangeTracker.Entries<Notification>().First().Entity.RecipientId;
            var attempt = Attempts.AddOrUpdate(recipient, 1, (_, current) => current + 1);
            await observe(recipient, attempt, cancellationToken);
            return result;
        }
    }
}

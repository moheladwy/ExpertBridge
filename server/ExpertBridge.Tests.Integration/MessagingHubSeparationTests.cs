// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Collections.Concurrent;
using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Net;
using System.Net.Http.Json;
using System.Reflection;
using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Serialization;
using ExpertBridge.Api.Controllers;
using ExpertBridge.Api.Middleware;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Requests.CreateMessage;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Data.Interceptors;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Extensions;
using ExpertBridge.Notifications.Messaging;
using ExpertBridge.Notifications.Models;
using ExpertBridge.Worker.Consumers;
using ExpertBridge.Worker.Services;
using FluentValidation;
using MassTransit;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using static ExpertBridge.Tests.Integration.JobApplicationRejectionTests;
using static ExpertBridge.Tests.Integration.NotificationConsumerTestSupport;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     Drives chat sends through the real MVC route and both SignalR hubs over a real (long-polling) transport,
///     with the notification preview carried by the actual Worker consumer into PostgreSQL.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class MessagingHubSeparationTests(PostgresFixture database)
{
    private const string MessagingHubPath = "/api/messagingHub";
    private const string NotificationsHubPath = "/api/notificationsHub";
    private static readonly string MaximumChat = string.Concat(Enumerable.Repeat("chat ", 200));

    [Fact]
    public async Task ChatSend_DeliversFullMessageOnlyOnMessagingHubAndABoundedPreviewOnlyOnNotificationsHub()
    {
        var row = await SeedChatAsync();
        var publisher = ChatPublishEndpoint.Create();
        await using var api = await StartAsync(publisher);
        await using var sender = await Participant.ConnectAsync(api, row.Hirer);
        await using var recipient = await Participant.ConnectAsync(api, row.Worker);
        await using var third = await Participant.ConnectAsync(api, row.Third);
        using var senderHttp = Client(api.GetTestClient(), row.Hirer);
        using var recipientHttp = Client(api.GetTestClient(), row.Worker);

        using var sent = await senderHttp.PostAsJsonAsync("/api/messages", new { chatId = row.Chat.Id, content = MaximumChat });
        sent.StatusCode.ShouldBe(HttpStatusCode.OK);
        var response = await sent.Content.ReadFromJsonAsync<JsonElement>();
        response.GetProperty("content").GetString().ShouldBe(MaximumChat);

        var frame = await recipient.Messaging.WaitForAsync("ReceiveMessage", _ => true);
        frame.GetProperty("chatId").GetString().ShouldBe(row.Chat.Id);
        frame.GetProperty("senderId").GetString().ShouldBe(row.Hirer.Id);
        frame.GetProperty("receiverId").GetString().ShouldBe(row.Worker.Id);
        frame.GetProperty("content").GetString().ShouldBe(MaximumChat);

        var history = await recipientHttp.GetFromJsonAsync<JsonElement>($"/api/messages?chatId={row.Chat.Id}");
        history.GetArrayLength().ShouldBe(1);
        history[0].GetProperty("content").GetString().ShouldBe(frame.GetProperty("content").GetString());
        history[0].GetProperty("senderId").GetString().ShouldBe(row.Hirer.Id);
        // PostgreSQL stores microseconds: history is the POST/live timestamp truncated (not rounded) to 6 digits.
        var postedAt = response.GetProperty("createdAt").GetDateTime().ToUniversalTime();
        history[0].GetProperty("createdAt").GetDateTime().ToUniversalTime().Ticks
            .ShouldBe(postedAt.Ticks - postedAt.Ticks % 10);
        // One stable message id identifies the message in the POST response, the live frame and history.
        response.TryGetProperty("id", out var responseId).ShouldBeTrue("the POST response carries the message id");
        responseId.GetString().ShouldNotBeNullOrEmpty();
        frame.TryGetProperty("id", out var frameId).ShouldBeTrue("the live frame carries the message id");
        frameId.GetString().ShouldBe(responseId.GetString());
        history[0].TryGetProperty("id", out var historyId).ShouldBeTrue("history carries the message id");
        historyId.GetString().ShouldBe(responseId.GetString());

        var envelope = publisher.Batches.ShouldHaveSingleItem();
        var preview = envelope.Notifications.ShouldHaveSingleItem();
        preview.RecipientId.ShouldBe(row.Worker.Id);
        await ConsumeAsync(api, envelope);
        var notice = await recipient.Notifications.WaitForAsync("ReceiveNotification", _ => true);
        var noticeText = notice.GetProperty("message").GetString()!;
        noticeText.ShouldStartWith("Hirer sent you a message: chat ");
        noticeText.Length.ShouldBeLessThanOrEqualTo(500);
        noticeText.ShouldEndWith("…");
        await using (var db = database.CreateContext())
        {
            var stored = await db.Notifications.SingleAsync(n => n.Id == notice.GetProperty("id").GetString());
            stored.RecipientId.ShouldBe(row.Worker.Id);
            stored.Message.ShouldBe(noticeText);
            (await db.Notifications.CountAsync(n => n.RecipientId == row.Hirer.Id || n.RecipientId == row.Third.Id))
                .ShouldBe(0);
        }

        await Participant.BarrierAsync(api, sender, recipient, third);
        recipient.Messaging.Received.ShouldHaveSingleItem().Event.ShouldBe("ReceiveMessage");
        recipient.Notifications.Received.ShouldHaveSingleItem().Event.ShouldBe("ReceiveNotification");
        sender.Messaging.Received.ShouldBeEmpty();
        sender.Notifications.Received.ShouldBeEmpty();
        third.Messaging.Received.ShouldBeEmpty();
        third.Notifications.Received.ShouldBeEmpty();
    }

    [Fact]
    public async Task FailedBrokerEnqueueAfterPersistence_StillReturnsTheSavedMessageAndDeliversTheHubFrame()
    {
        var row = await SeedChatAsync();
        var publisher = ChatPublishEndpoint.Create((_, _) => throw new InvalidOperationException("Broker unavailable."));
        await using var api = await StartAsync(publisher);
        await using var recipient = await Participant.ConnectAsync(api, row.Worker);
        using var senderHttp = Client(api.GetTestClient(), row.Hirer);

        using var sent = await senderHttp.PostAsJsonAsync("/api/messages", new { chatId = row.Chat.Id, content = "Still here" });

        sent.StatusCode.ShouldBe(HttpStatusCode.OK);
        (await sent.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("content").GetString().ShouldBe("Still here");
        (await recipient.Messaging.WaitForAsync("ReceiveMessage", _ => true)).GetProperty("content").GetString()
            .ShouldBe("Still here");
        publisher.Attempts.ShouldBe(1);
        await using var db = database.CreateContext();
        (await db.Messages.CountAsync(m => m.ChatId == row.Chat.Id)).ShouldBe(1);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(0);
    }

    [Fact]
    public async Task FailedHubSendAfterPersistence_StillReturnsTheSavedMessageAndEnqueuesThePreview()
    {
        var row = await SeedChatAsync();
        var publisher = ChatPublishEndpoint.Create();
        await using var api = await StartAsync(publisher, services =>
            services.AddSingleton<IHubContext<MessagingHub, IMessagingClient>>(new FailingMessagingHubContext()));
        await using var recipient = await Participant.ConnectAsync(api, row.Worker);
        using var senderHttp = Client(api.GetTestClient(), row.Hirer);

        using var sent = await senderHttp.PostAsJsonAsync("/api/messages", new { chatId = row.Chat.Id, content = "Saved anyway" });

        sent.StatusCode.ShouldBe(HttpStatusCode.OK);
        (await sent.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("content").GetString().ShouldBe("Saved anyway");
        await using (var db = database.CreateContext())
        {
            (await db.Messages.CountAsync(m => m.ChatId == row.Chat.Id)).ShouldBe(1);
        }

        var envelope = publisher.Batches.ShouldHaveSingleItem();
        await ConsumeAsync(api, envelope);
        (await recipient.Notifications.WaitForAsync("ReceiveNotification", _ => true)).GetProperty("message").GetString()
            .ShouldBe($"{row.Hirer.FirstName} sent you a message: Saved anyway");
        await Participant.BarrierAsync(api, recipient);
        recipient.Messaging.Received.ShouldBeEmpty();
    }

    [Fact]
    public async Task HubSendDoesNotWaitForTheBrokerPublish()
    {
        var row = await SeedChatAsync();
        Participant? recipient = null;
        var observedDuringPublish = false;
        var publisher = ChatPublishEndpoint.Create(async (_, _) =>
        {
            observedDuringPublish = await recipient!.Messaging.TryWaitForAsync("ReceiveMessage", TimeSpan.FromSeconds(5));
        });
        await using var api = await StartAsync(publisher);
        recipient = await Participant.ConnectAsync(api, row.Worker);
        await using var connected = recipient;
        using var senderHttp = Client(api.GetTestClient(), row.Hirer);

        using var sent = await senderHttp.PostAsJsonAsync("/api/messages", new { chatId = row.Chat.Id, content = "In parallel" });

        sent.StatusCode.ShouldBe(HttpStatusCode.OK);
        publisher.Attempts.ShouldBe(1);
        observedDuringPublish.ShouldBeTrue("the messaging hub frame should not wait for the broker publish");
    }

    [Fact]
    public async Task StalledHubSendIsBoundedAndTheBrokerPublishStillHappens()
    {
        var row = await SeedChatAsync();
        var never = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var publisher = ChatPublishEndpoint.Create();
        await using var api = await StartAsync(publisher, services =>
            services.AddSingleton<IHubContext<MessagingHub, IMessagingClient>>(new FailingMessagingHubContext(() => never.Task)));
        using var senderHttp = Client(api.GetTestClient(), row.Hirer);
        var clock = Stopwatch.StartNew();

        var post = senderHttp.PostAsJsonAsync("/api/messages", new { chatId = row.Chat.Id, content = "Stalled hub" });

        (await Task.WhenAny(post, Task.Delay(TimeSpan.FromSeconds(20)))).ShouldBe(post,
            "a stalled messaging-hub send must not hold the committed POST");
        using var sent = await post;
        clock.Stop();
        sent.StatusCode.ShouldBe(HttpStatusCode.OK);
        (await sent.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("content").GetString().ShouldBe("Stalled hub");
        clock.Elapsed.ShouldBeGreaterThan(TimeSpan.FromSeconds(4));
        clock.Elapsed.ShouldBeLessThan(TimeSpan.FromSeconds(15));
        publisher.Batches.ShouldHaveSingleItem().Notifications.ShouldHaveSingleItem().RecipientId.ShouldBe(row.Worker.Id);
        await using var db = database.CreateContext();
        (await db.Messages.CountAsync(m => m.ChatId == row.Chat.Id)).ShouldBe(1);
    }

    [Fact]
    public async Task StalledBrokerPublishIsCancelledAfterFiveSecondsWithoutFailingTheCommittedSend()
    {
        var row = await SeedChatAsync();
        CancellationToken observed = default;
        var publisher = ChatPublishEndpoint.Create(async (_, token) =>
        {
            observed = token;
            await Task.Delay(Timeout.Infinite, token).WaitAsync(TimeSpan.FromSeconds(20), CancellationToken.None);
        });
        await using var api = await StartAsync(publisher);
        await using var recipient = await Participant.ConnectAsync(api, row.Worker);
        using var senderHttp = Client(api.GetTestClient(), row.Hirer);
        var clock = Stopwatch.StartNew();

        using var sent = await senderHttp.PostAsJsonAsync("/api/messages", new { chatId = row.Chat.Id, content = "Stalled broker" });

        clock.Stop();
        sent.StatusCode.ShouldBe(HttpStatusCode.OK);
        observed.IsCancellationRequested.ShouldBeTrue();
        clock.Elapsed.ShouldBeGreaterThan(TimeSpan.FromSeconds(4));
        clock.Elapsed.ShouldBeLessThan(TimeSpan.FromSeconds(15));
        (await recipient.Messaging.WaitForAsync("ReceiveMessage", _ => true)).GetProperty("content").GetString()
            .ShouldBe("Stalled broker");
        await using var db = database.CreateContext();
        (await db.Messages.CountAsync(m => m.ChatId == row.Chat.Id)).ShouldBe(1);
    }

    [Fact]
    public async Task MessagingReady_ArrivesOnlyAfterTheGroupJoin()
    {
        var row = await SeedChatAsync();
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var api = await StartAsync(ChatPublishEndpoint.Create(), services =>
            services.AddScoped<INotificationProfileGroupResolver>(sp => new GatedProfileGroupResolver(
                ActivatorUtilities.CreateInstance<NotificationProfileGroupResolver>(sp), gate.Task)));
        await using var connection = Participant.Build(api, MessagingHubPath, row.Worker.Email);
        var ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var received = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        connection.On("MessagingReady", () => ready.TrySetResult());
        connection.On<JsonElement>("ReceiveMessage", payload => received.TrySetResult(payload.Clone()));

        await connection.StartAsync();

        // The handshake has completed, but the profile lookup (and so the group join) is still blocked.
        ready.Task.IsCompleted.ShouldBeFalse();
        gate.TrySetResult();
        (await Task.WhenAny(ready.Task, Task.Delay(TimeSpan.FromSeconds(10))) == ready.Task)
            .ShouldBeTrue("MessagingReady must arrive once the connection has joined its profile group");

        var hub = api.Services.GetRequiredService<IHubContext<MessagingHub, IMessagingClient>>();
        await hub.Clients.Group(row.Worker.Id).ReceiveMessage(new Message
        {
            Id = "ready-probe", ChatId = row.Chat.Id, SenderId = row.Hirer.Id, ReceiverId = row.Worker.Id,
            Content = "after ready", CreatedAt = DateTime.UtcNow
        });
        (await Task.WhenAny(received.Task, Task.Delay(TimeSpan.FromSeconds(5))) == received.Task)
            .ShouldBeTrue("a group frame sent after MessagingReady must reach the connection");
        (await received.Task).GetProperty("id").GetString().ShouldBe("ready-probe");
    }

    [Theory]
    [InlineData(MessagingHubPath)]
    [InlineData(NotificationsHubPath)]
    public async Task AnonymousNegotiationIsChallenged(string hub)
    {
        await using var api = await StartAsync(ChatPublishEndpoint.Create());
        using var anonymous = api.GetTestClient();

        using var negotiate = await anonymous.PostAsync(new Uri($"{hub}/negotiate?negotiateVersion=1", UriKind.Relative), null);

        negotiate.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        await using var connection = Participant.Build(api, hub, email: null);
        var failure = await Should.ThrowAsync<HttpRequestException>(() => connection.StartAsync());
        failure.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
    }

    private static async Task ConsumeAsync(WebApplication api, SendNotificationsRequestMessage envelope)
    {
        await using var scope = api.Services.CreateAsyncScope();
        var consumer = new NotificationSendingPipelineConsumer(NullLogger<NotificationSendingPipelineConsumer>.Instance,
            new NotificationDeliveryStore(new ContextFactory(() => scope.ServiceProvider
                .GetRequiredService<IDbContextFactory<ExpertBridgeDbContext>>().CreateDbContext())),
            scope.ServiceProvider.GetRequiredService<RecipientRealtimePublisher>());
        await consumer.Consume(Envelope(Guid.NewGuid(), envelope.Notifications));
    }

    private async Task<(Profile Hirer, Profile Worker, Profile Third, Chat Chat)> SeedChatAsync()
    {
        var hirer = CreateProfile("Hirer");
        var worker = CreateProfile("Worker");
        var third = CreateProfile("Third");
        var job = new Job
        {
            Title = "Build a site", Description = "Description", ActualCost = 675m, Area = "Remote",
            Author = hirer, AuthorId = hirer.Id, Worker = worker, WorkerId = worker.Id, Status = JobStatusEnum.Accepted,
            Chat = new Chat { HirerId = hirer.Id, WorkerId = worker.Id }
        };
        await using var db = database.CreateContext();
        db.Jobs.Add(job);
        db.Profiles.Add(third);
        await db.SaveChangesAsync();
        return (hirer, worker, third, job.Chat);
    }

    private async Task<WebApplication> StartAsync(ChatPublishEndpoint publisher, Action<IServiceCollection>? configure = null)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseTestServer();
        var services = builder.Services;
        services.AddControllers(o =>
            {
                o.CacheProfiles.Add(CacheProfiles.Default,
                    new CacheProfile { Duration = 300, Location = ResponseCacheLocation.Any });
                o.CacheProfiles.Add(CacheProfiles.PersonalizedContent,
                    new CacheProfile { Duration = 180, Location = ResponseCacheLocation.Any, VaryByHeader = "Authorization" });
            })
            .AddApplicationPart(typeof(MessagesController).Assembly)
            .AddJsonOptions(o => o.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter()));
        services.AddAuthorization();
        services.AddAuthentication("fixture")
            .AddScheme<AuthenticationSchemeOptions, JobLifecycleApi.FixtureAuthentication>("fixture", _ => { });
        services.AddHttpContextAccessor();
        services.AddDbContextFactory<ExpertBridgeDbContext>(o =>
        {
            o.UseNpgsql(database.ConnectionString, pg => pg.UseVector());
            o.AddInterceptors(new SoftDeleteInterceptor());
        });
        services.AddScoped<AuthorizationHelper>();
        services.AddScoped(sp => new UserService(sp.GetRequiredService<AuthorizationHelper>(),
            sp.GetRequiredService<ExpertBridgeDbContext>(), null!, null!));
        services.AddSingleton((IPublishEndpoint)(object)publisher);
        builder.AddNotifications();
        builder.AddMessaging();
        services.AddScoped<INotificationProfileGroupResolver, NotificationProfileGroupResolver>();
        services.AddScoped<IValidator<CreateMessageRequest>, CreateMessageRequestValidator>();
        services.AddScoped<MessagingService>();
        configure?.Invoke(services);

        var app = builder.Build();
        app.UseMiddleware<GlobalExceptionMiddleware>();
        app.UseRouting();
        app.UseAuthentication();
        app.UseAuthorization();
        app.UseMiddleware<EmailVerifiedMiddleware>();
        app.MapControllers();
        app.MapHub<NotificationsHub>(NotificationsHubPath);
        app.MapHub<MessagingHub>(MessagingHubPath);
        await app.StartAsync();
        return app;
    }

    /// <summary>One profile's two real hub connections, each recording every non-control frame by hub URL.</summary>
    private sealed class Participant : IAsyncDisposable
    {
        private const string ControlPrefix = "control:";

        private Participant(Profile profile, Recorder messaging, Recorder notifications)
        {
            Profile = profile;
            Messaging = messaging;
            Notifications = notifications;
        }

        public Profile Profile { get; }
        public Recorder Messaging { get; }
        public Recorder Notifications { get; }

        public static async Task<Participant> ConnectAsync(WebApplication api, Profile profile)
        {
            var participant = new Participant(profile, new Recorder(Build(api, MessagingHubPath, profile.Email)),
                new Recorder(Build(api, NotificationsHubPath, profile.Email)));
            try
            {
                await participant.Messaging.Connection.StartAsync();
                await participant.Notifications.Connection.StartAsync();
                // The handshake completes before OnConnectedAsync joins the profile group, so wait for a group frame.
                await ControlAsync(api, participant, "ready", untilReceived: true);
                return participant;
            }
            catch
            {
                // Do not leak a partially opened pair of connections when setup fails or times out.
                await participant.DisposeAsync();
                throw;
            }
        }

        public static HubConnection Build(WebApplication api, string hub, string? email)
        {
            var server = api.GetTestServer();
            return new HubConnectionBuilder()
                .WithUrl(new Uri(server.BaseAddress, hub), options =>
                {
                    options.Transports = HttpTransportType.LongPolling;
                    options.HttpMessageHandlerFactory = _ => server.CreateHandler();
                    if (email is not null)
                    {
                        options.Headers["X-Test-Email"] = email;
                    }
                })
                .Build();
        }

        /// <summary>Sends a control frame to every connection after the action under test; per-connection order
        /// guarantees any earlier forbidden frame would already have been recorded.</summary>
        public static async Task BarrierAsync(WebApplication api, params Participant[] participants)
        {
            foreach (var participant in participants)
            {
                await ControlAsync(api, participant, "barrier", untilReceived: false);
            }
        }

        private static async Task ControlAsync(WebApplication api, Participant participant, string tag, bool untilReceived)
        {
            var marker = $"{ControlPrefix}{tag}:{Guid.NewGuid():N}";
            var messagingHub = api.Services.GetRequiredService<IHubContext<MessagingHub, IMessagingClient>>();
            var notificationsHub = api.Services.GetRequiredService<IHubContext<NotificationsHub, INotificationClient>>();
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var messagingSeen = participant.Messaging.Controls(marker);
            var notificationsSeen = participant.Notifications.Controls(marker);
            do
            {
                if (messagingHub is not FailingMessagingHubContext && !messagingSeen.IsCompleted)
                {
                    await messagingHub.Clients.Group(participant.Profile.Id).ReceiveMessage(new Message
                    {
                        Id = marker, ChatId = marker, SenderId = marker, ReceiverId = participant.Profile.Id, Content = marker
                    });
                }

                if (!notificationsSeen.IsCompleted)
                {
                    await notificationsHub.Clients.Group(participant.Profile.Id).ReceiveNotification(new NotificationResponse
                    {
                        Id = marker, RecipientId = participant.Profile.Id, Message = marker, CreatedAt = DateTime.UtcNow
                    });
                }

                var both = Task.WhenAll(
                    messagingHub is FailingMessagingHubContext ? Task.CompletedTask : messagingSeen, notificationsSeen);
                if (!untilReceived)
                {
                    await both.WaitAsync(timeout.Token);
                    return;
                }

                if (await Task.WhenAny(both, Task.Delay(50, timeout.Token)) == both)
                {
                    return;
                }

                // Task.WhenAny returns the cancelled delay without throwing, so end the loop explicitly.
                if (timeout.IsCancellationRequested)
                {
                    throw new TimeoutException($"The {tag} control frame did not reach both hub connections within 10 seconds.");
                }
            } while (true);
        }

        public async ValueTask DisposeAsync()
        {
            await Messaging.Connection.DisposeAsync();
            await Notifications.Connection.DisposeAsync();
            Messaging.Dispose();
            Notifications.Dispose();
        }

        internal sealed class Recorder : IDisposable
        {
            private readonly ConcurrentDictionary<string, TaskCompletionSource> _controls = new();
            private readonly ConcurrentQueue<(string Event, JsonElement Payload)> _received = new();
            private readonly SemaphoreSlim _arrived = new(0);

            public Recorder(HubConnection connection)
            {
                Connection = connection;
                connection.On<JsonElement>("ReceiveMessage", payload => Record("ReceiveMessage", payload, "chatId"));
                connection.On<JsonElement>("ReceiveNotification", payload => Record("ReceiveNotification", payload, "id"));
            }

            public HubConnection Connection { get; }

            public void Dispose() => _arrived.Dispose();

            public IReadOnlyCollection<(string Event, JsonElement Payload)> Received => _received.ToArray();

            public Task Controls(string marker) =>
                _controls.GetOrAdd(marker, _ => new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously)).Task;

            public async Task<JsonElement> WaitForAsync(string eventName, Func<JsonElement, bool> match)
            {
                using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                while (true)
                {
                    foreach (var (name, payload) in _received)
                    {
                        if (name == eventName && match(payload)) return payload;
                    }

                    await _arrived.WaitAsync(timeout.Token);
                }
            }

            public async Task<bool> TryWaitForAsync(string eventName, TimeSpan within)
            {
                try
                {
                    using var timeout = new CancellationTokenSource(within);
                    while (true)
                    {
                        if (_received.Any(r => r.Event == eventName)) return true;
                        await _arrived.WaitAsync(timeout.Token);
                    }
                }
                catch (OperationCanceledException)
                {
                    return false;
                }
            }

            private void Record(string eventName, JsonElement payload, string key)
            {
                var id = payload.GetProperty(key).GetString() ?? "";
                if (id.StartsWith(ControlPrefix, StringComparison.Ordinal))
                {
                    _controls.GetOrAdd(id, _ => new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously))
                        .TrySetResult();
                    return;
                }

                _received.Enqueue((eventName, payload.Clone()));
                _arrived.Release();
            }
        }
    }

    [SuppressMessage("Performance", "CA1812", Justification = "DispatchProxy instantiates this type at runtime.")]
    [SuppressMessage("Performance", "CA1852", Justification = "DispatchProxy subclasses this type at runtime.")]
    internal class ChatPublishEndpoint : DispatchProxy
    {
        private int _attempts;
        private Func<object?, CancellationToken, Task> _publish = (_, _) => Task.CompletedTask;

        public ConcurrentQueue<SendNotificationsRequestMessage> Batches { get; } = new();
        public int Attempts => Volatile.Read(ref _attempts);

        public static ChatPublishEndpoint Create(Func<object?, CancellationToken, Task>? publish = null)
        {
            var endpoint = (ChatPublishEndpoint)(object)DispatchProxy.Create<IPublishEndpoint, ChatPublishEndpoint>();
            if (publish is not null) endpoint._publish = publish;
            return endpoint;
        }

        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name != "Publish")
            {
                throw new NotSupportedException($"Unexpected publish endpoint call: {targetMethod?.Name}");
            }

            Interlocked.Increment(ref _attempts);
            var message = args?.FirstOrDefault();
            var token = args?.OfType<CancellationToken>().FirstOrDefault() ?? default;
            return PublishAsync(message, token);
        }

        private async Task PublishAsync(object? message, CancellationToken token)
        {
            await _publish(message, token);
            if (message is SendNotificationsRequestMessage batch) Batches.Enqueue(batch);
        }
    }

    /// <summary>Delegates to the real resolver only after <paramref name="gate"/> completes, holding the group join.</summary>
    private sealed class GatedProfileGroupResolver(INotificationProfileGroupResolver inner, Task gate)
        : INotificationProfileGroupResolver
    {
        public async Task<string?> GetProfileIdAsync(ClaimsPrincipal principal, CancellationToken cancellationToken)
        {
            await gate.WaitAsync(cancellationToken);
            return await inner.GetProfileIdAsync(principal, cancellationToken);
        }
    }

    /// <summary>A messaging backplane that throws by default, or runs <paramref name="receive"/> (e.g. a stall).</summary>
    private sealed class FailingMessagingHubContext(Func<Task>? receive = null) :
        IHubContext<MessagingHub, IMessagingClient>, IHubClients<IMessagingClient>, IMessagingClient
    {
        IHubClients<IMessagingClient> IHubContext<MessagingHub, IMessagingClient>.Clients => this;
        IGroupManager IHubContext<MessagingHub, IMessagingClient>.Groups => throw new NotSupportedException();

        public IMessagingClient Group(string groupName) => this;
        public IMessagingClient All => throw new NotSupportedException();
        public IMessagingClient AllExcept(IReadOnlyList<string> excludedConnectionIds) => throw new NotSupportedException();
        public IMessagingClient Client(string connectionId) => throw new NotSupportedException();
        public IMessagingClient Clients(IReadOnlyList<string> connectionIds) => throw new NotSupportedException();
        public IMessagingClient Groups(IReadOnlyList<string> groupNames) => throw new NotSupportedException();
        public IMessagingClient GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) =>
            throw new NotSupportedException();
        public IMessagingClient User(string userId) => throw new NotSupportedException();
        public IMessagingClient Users(IReadOnlyList<string> userIds) => throw new NotSupportedException();

        public Task ReceiveMessage(Message message) =>
            receive?.Invoke() ?? throw new InvalidOperationException("Messaging backplane unavailable.");

        public Task MessagingReady() => Task.CompletedTask;
    }
}

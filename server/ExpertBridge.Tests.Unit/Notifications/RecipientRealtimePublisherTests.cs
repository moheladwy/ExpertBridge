// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Reflection;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;
using RealtimeNotificationResponse = ExpertBridge.Notifications.Models.NotificationResponse;

namespace ExpertBridge.Tests.Unit.Notifications;

public sealed class RecipientRealtimePublisherTests
{
    [Fact]
    public async Task SendNotificationAsync_UsesOnlyTheRecipientProfileGroup()
    {
        var (publisher, hubClientsProxy, clientProxy) = CreatePublisher();
        var notification = new RealtimeNotificationResponse
        {
            Id = "notification-1",
            RecipientId = "recipient-profile",
            Message = "Synthetic private notification",
            CreatedAt = DateTime.UtcNow
        };

        await publisher.SendNotificationAsync("recipient-profile", notification);

        hubClientsProxy.GroupName.ShouldBe("recipient-profile");
        hubClientsProxy.BroadcastRequested.ShouldBeFalse();
        clientProxy.Notification.ShouldBe(notification);
    }

    [Fact]
    public async Task SendNotificationAsync_StopsWaitingForAStalledBackplaneWhenCancelled()
    {
        var (publisher, _, clientProxy) = CreatePublisher();
        clientProxy.Result = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously).Task;
        using var cancellation = new CancellationTokenSource();
        var send = publisher.SendNotificationAsync("recipient-profile", new RealtimeNotificationResponse
        {
            Id = "notification-1", RecipientId = "recipient-profile", Message = "Stalled", CreatedAt = DateTime.UtcNow
        }, cancellation.Token);

        await cancellation.CancelAsync();

        (await Task.WhenAny(send, Task.Delay(TimeSpan.FromSeconds(5)))).ShouldBe(send,
            "a cancelled caller must not keep waiting for a stalled backplane send");
        await Should.ThrowAsync<OperationCanceledException>(send);
    }

    private static (RecipientRealtimePublisher Publisher, HubClientsProxy HubClients, NotificationClientProxy Client)
        CreatePublisher()
    {
        var client = DispatchProxy.Create<INotificationClient, NotificationClientProxy>();
        var clientProxy = (NotificationClientProxy)(object)client;
        var clients = DispatchProxy.Create<IHubClients<INotificationClient>, HubClientsProxy>();
        var hubClientsProxy = (HubClientsProxy)(object)clients;
        hubClientsProxy.Client = client;
        var hubContext = DispatchProxy.Create<
            IHubContext<NotificationsHub, INotificationClient>, HubContextProxy>();
        ((HubContextProxy)(object)hubContext).Clients = clients;

        return (new RecipientRealtimePublisher(hubContext), hubClientsProxy, clientProxy);
    }
}

public class HubContextProxy : DispatchProxy
{
    public IHubClients<INotificationClient> Clients { get; set; } = null!;

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
        targetMethod?.Name == "get_Clients" ? Clients : throw new NotSupportedException();
}

public class HubClientsProxy : DispatchProxy
{
    public INotificationClient Client { get; set; } = null!;
    public string? GroupName { get; private set; }
    public bool BroadcastRequested { get; private set; }

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        if (targetMethod?.Name == "Group")
        {
            GroupName = args?[0] as string;
            return Client;
        }

        if (targetMethod?.Name == "get_All" || targetMethod?.Name == "All")
        {
            BroadcastRequested = true;
            throw new InvalidOperationException("Recipient routing must not broadcast to all clients.");
        }

        throw new NotSupportedException($"Unexpected hub clients call: {targetMethod?.Name}");
    }
}

public class NotificationClientProxy : DispatchProxy
{
    public RealtimeNotificationResponse? Notification { get; private set; }
    public Task Result { get; set; } = Task.CompletedTask;

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        if (targetMethod?.Name == nameof(INotificationClient.ReceiveNotification))
        {
            Notification = (RealtimeNotificationResponse)args![0]!;
            return Result;
        }

        throw new NotSupportedException($"Unexpected notification client call: {targetMethod?.Name}");
    }
}

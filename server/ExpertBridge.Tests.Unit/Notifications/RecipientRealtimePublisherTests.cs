// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Reflection;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;
using RealtimeMessage = ExpertBridge.Notifications.Models.Message;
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
    public async Task SendMessageAsync_UsesOnlyTheReceiverProfileGroup()
    {
        var (publisher, hubClientsProxy, clientProxy) = CreateLegacyMessagePublisher();
        var message = new RealtimeMessage
        {
            SenderId = "sender-profile",
            ReceiverId = "recipient-profile",
            ChatId = "chat-1",
            Content = "Synthetic private message",
            CreatedAt = DateTime.UtcNow
        };

        await publisher.SendMessageAsync("recipient-profile", message);

        hubClientsProxy.GroupName.ShouldBe("recipient-profile");
        hubClientsProxy.BroadcastRequested.ShouldBeFalse();
        clientProxy.Message.ShouldBe(message);
    }

    private static (LegacyMessageRealtimePublisher Publisher, HubClientsProxy HubClients, NotificationClientProxy Client)
        CreateLegacyMessagePublisher()
    {
        var client = DispatchProxy.Create<INotificationClient, NotificationClientProxy>();
        var clientProxy = (NotificationClientProxy)(object)client;
        var clients = DispatchProxy.Create<IHubClients<INotificationClient>, HubClientsProxy>();
        var hubClientsProxy = (HubClientsProxy)(object)clients;
        hubClientsProxy.Client = client;
        var hubContext = DispatchProxy.Create<
            IHubContext<NotificationsHub, INotificationClient>, HubContextProxy>();
        ((HubContextProxy)(object)hubContext).Clients = clients;

        return (new LegacyMessageRealtimePublisher(hubContext), hubClientsProxy, clientProxy);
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
    public RealtimeMessage? Message { get; private set; }

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        if (targetMethod?.Name == nameof(INotificationClient.ReceiveNotification))
        {
            Notification = (RealtimeNotificationResponse)args![0]!;
            return Task.CompletedTask;
        }

        if (targetMethod?.Name == nameof(INotificationClient.ReceiveMessage))
        {
            Message = (RealtimeMessage)args![0]!;
            return Task.CompletedTask;
        }

        throw new NotSupportedException($"Unexpected notification client call: {targetMethod?.Name}");
    }
}

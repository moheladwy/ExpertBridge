// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Reflection;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Messaging;
using Microsoft.AspNetCore.Authorization;
using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;
using RealtimeMessage = ExpertBridge.Notifications.Models.Message;

namespace ExpertBridge.Tests.Unit.Notifications;

public sealed class MessageRealtimePublisherTests
{
    [Fact]
    public void MessagingHub_RequiresAuthentication()
    {
        typeof(MessagingHub).GetCustomAttributes(typeof(AuthorizeAttribute), inherit: true)
            .ShouldNotBeEmpty();
    }

    [Fact]
    public async Task SendMessageAsync_UsesOnlyTheReceiverProfileGroup()
    {
        var client = DispatchProxy.Create<IMessagingClient, MessagingClientProxy>();
        var clientProxy = (MessagingClientProxy)(object)client;
        var clients = DispatchProxy.Create<IHubClients<IMessagingClient>, MessagingHubClientsProxy>();
        var hubClientsProxy = (MessagingHubClientsProxy)(object)clients;
        hubClientsProxy.Client = client;
        var hubContext = DispatchProxy.Create<
            IHubContext<MessagingHub, IMessagingClient>, MessagingHubContextProxy>();
        ((MessagingHubContextProxy)(object)hubContext).Clients = clients;
        var publisher = new MessageRealtimePublisher(hubContext);
        var message = new RealtimeMessage
        {
            Id = "message-1",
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
}

public class MessagingHubContextProxy : DispatchProxy
{
    public IHubClients<IMessagingClient> Clients { get; set; } = null!;

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
        targetMethod?.Name == "get_Clients" ? Clients : throw new NotSupportedException();
}

public class MessagingHubClientsProxy : DispatchProxy
{
    public IMessagingClient Client { get; set; } = null!;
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

public class MessagingClientProxy : DispatchProxy
{
    public RealtimeMessage? Message { get; private set; }

    protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
    {
        if (targetMethod?.Name == nameof(IMessagingClient.ReceiveMessage))
        {
            Message = (RealtimeMessage)args![0]!;
            return Task.CompletedTask;
        }

        throw new NotSupportedException($"Unexpected messaging client call: {targetMethod?.Name}");
    }
}

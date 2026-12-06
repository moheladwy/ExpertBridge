// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;

namespace ExpertBridge.Notifications;

/// <summary>
/// Keeps delivery on the legacy notifications hub during the client rollout. Remove after all
/// clients have moved their message connection to <c>/api/messagingHub</c>.
/// </summary>
public sealed class LegacyMessageRealtimePublisher
{
    private readonly IHubContext<NotificationsHub, INotificationClient> _hubContext;

    public LegacyMessageRealtimePublisher(IHubContext<NotificationsHub, INotificationClient> hubContext)
    {
        _hubContext = hubContext;
    }

    public Task SendMessageAsync(string recipientProfileId, Message message)
    {
        ArgumentException.ThrowIfNullOrEmpty(recipientProfileId);
        ArgumentNullException.ThrowIfNull(message);

        return _hubContext.Clients.Group(recipientProfileId).ReceiveMessage(message);
    }
}

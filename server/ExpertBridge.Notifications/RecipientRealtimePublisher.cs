// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;

namespace ExpertBridge.Notifications;

/// <summary>
/// Sends realtime events only to the authenticated recipient's profile group.
/// </summary>
public sealed class RecipientRealtimePublisher
{
    private readonly IHubContext<NotificationsHub, INotificationClient> _hubContext;

    /// <summary>
    /// Initializes a new instance of the <see cref="RecipientRealtimePublisher"/> class.
    /// </summary>
    public RecipientRealtimePublisher(IHubContext<NotificationsHub, INotificationClient> hubContext)
    {
        _hubContext = hubContext;
    }

    /// <summary>
    /// Sends a notification to the recipient profile's connections.
    /// </summary>
    public Task SendNotificationAsync(string recipientProfileId, NotificationResponse notification)
    {
        ArgumentException.ThrowIfNullOrEmpty(recipientProfileId);
        ArgumentNullException.ThrowIfNull(notification);

        return _hubContext.Clients.Group(recipientProfileId).ReceiveNotification(notification);
    }

    /// <summary>
    /// Sends a chat message to the receiver profile's connections.
    /// </summary>
    public Task SendMessageAsync(string recipientProfileId, Message message)
    {
        ArgumentException.ThrowIfNullOrEmpty(recipientProfileId);
        ArgumentNullException.ThrowIfNull(message);

        return _hubContext.Clients.Group(recipientProfileId).ReceiveMessage(message);
    }
}

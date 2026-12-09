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
    /// <remarks>
    /// The typed hub client cannot cancel a backplane send in flight; <paramref name="cancellationToken"/> stops the
    /// caller from waiting for it.
    /// </remarks>
    public Task SendNotificationAsync(string recipientProfileId, NotificationResponse notification,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrEmpty(recipientProfileId);
        ArgumentNullException.ThrowIfNull(notification);

        return _hubContext.Clients.Group(recipientProfileId).ReceiveNotification(notification)
            .WaitAsync(cancellationToken);
    }
}

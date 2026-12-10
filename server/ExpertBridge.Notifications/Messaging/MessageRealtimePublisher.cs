// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.SignalR;

namespace ExpertBridge.Notifications.Messaging;

/// <summary>Publishes chat messages only to the recipient profile's connections.</summary>
public sealed class MessageRealtimePublisher
{
    private readonly IHubContext<MessagingHub, IMessagingClient> _hubContext;

    /// <summary>Creates a publisher for the dedicated messaging hub.</summary>
    public MessageRealtimePublisher(IHubContext<MessagingHub, IMessagingClient> hubContext)
    {
        _hubContext = hubContext;
    }

    /// <summary>Sends a message to the supplied recipient profile's connections.</summary>
    /// <remarks>
    /// The typed hub client cannot cancel a backplane send in flight; <paramref name="cancellationToken"/> stops the
    /// caller from waiting for it.
    /// </remarks>
    public Task SendMessageAsync(string recipientProfileId, Message message, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrEmpty(recipientProfileId);
        ArgumentNullException.ThrowIfNull(message);

        return _hubContext.Clients.Group(recipientProfileId).ReceiveMessage(message).WaitAsync(cancellationToken);
    }
}

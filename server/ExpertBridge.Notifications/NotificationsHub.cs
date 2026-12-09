// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace ExpertBridge.Notifications;

/// <summary>
///     Defines the client-side contract for receiving real-time inbox notifications via SignalR.
///     Chat messages are delivered only by <see cref="Messaging.IMessagingClient.ReceiveMessage" /> on the messaging hub.
/// </summary>
public interface INotificationClient
{
    /// <summary>
    ///     Client-side method invoked by the server to deliver a real-time notification.
    /// </summary>
    /// <param name="notification">The notification response containing message, action URL, and metadata.</param>
    /// <returns>A task representing the asynchronous client-side notification handling.</returns>
    Task ReceiveNotification(NotificationResponse notification);
}

/// <summary>
///     SignalR hub for real-time delivery of inbox notifications to their recipients.
///     Chat messages use the separate messaging hub at /api/messagingHub.
/// </summary>
/// <remarks>
///     This hub implements the strongly-typed Hub&lt;INotificationClient&gt; pattern, ensuring type-safe client method
///     invocation.
///     **Connection Flow:**
///     1. Client establishes WebSocket connection to /api/notificationsHub endpoint
///     2. Hub assigns unique connection ID to each client
///     3. Server sends notifications to the authenticated recipient's profile group
///     4. Client can retrieve connection ID for diagnostics
///     **Use Cases:**
///     - Real-time notification delivery (comments, votes, job applications, offers, chat previews)
///     - Connection management for presence tracking
///     **Security:**
///     Requires SignalRClients CORS policy configured in Extensions project.
///     JWT authentication maps each connection to its database profile group; clients cannot choose group membership.
///     Hub lifecycle managed by ASP.NET Core SignalR infrastructure with automatic reconnection handling.
/// </remarks>
[Authorize]
public sealed class NotificationsHub : Hub<INotificationClient>
{
    private readonly INotificationProfileGroupResolver _profileGroupResolver;

    /// <summary>
    /// Initializes a new instance of the <see cref="NotificationsHub"/> class.
    /// </summary>
    public NotificationsHub(INotificationProfileGroupResolver profileGroupResolver)
    {
        _profileGroupResolver = profileGroupResolver;
    }

    /// <summary>
    ///     Joins an authenticated connection to the group for its own database profile.
    /// </summary>
    /// <returns>A task representing the asynchronous connection establishment.</returns>
    public override async Task OnConnectedAsync()
    {
        var principal = Context.User;
        if (principal?.Identity?.IsAuthenticated != true)
        {
            Context.Abort();
            return;
        }

        var profileId = await _profileGroupResolver.GetProfileIdAsync(
            principal, Context.ConnectionAborted);

        if (string.IsNullOrEmpty(profileId))
        {
            Context.Abort();
            return;
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, profileId, Context.ConnectionAborted);
        await base.OnConnectedAsync();
    }

    /// <summary>
    ///     Invoked when a client disconnects from the SignalR hub either gracefully or due to connection failure.
    ///     Can be overridden to implement cleanup logic (e.g., presence updates, connection mapping removal).
    /// </summary>
    /// <param name="exception">The exception that caused the disconnection, or null for graceful disconnection.</param>
    /// <returns>A task representing the asynchronous disconnection handling.</returns>
    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        await base.OnDisconnectedAsync(exception);
    }

    /// <summary>
    ///     Remotely callable method that returns the unique SignalR connection ID for the current client.
    ///     Used by clients to identify their connection for targeted message delivery or connection mapping.
    /// </summary>
    /// <returns>The unique connection identifier assigned by SignalR for this client connection.</returns>
    /// <remarks>
    ///     IMPORTANT: This MUST remain a method, not a property, to be callable from JavaScript/TypeScript clients.
    ///     SignalR remote procedure calls (RPCs) only work with methods, not properties.
    ///     Example client usage (JavaScript):
    ///     const connectionId = await connection.invoke("GetConnectionId");
    /// </remarks>
    public string GetConnectionId()
    {
        return Context.ConnectionId;
    }
}

// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Notifications.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace ExpertBridge.Notifications.Messaging;

/// <summary>Client contract for real-time chat messages.</summary>
public interface IMessagingClient
{
    /// <summary>Delivers a message to the authenticated recipient's connected clients.</summary>
    Task ReceiveMessage(Message message);
}

/// <summary>
/// Authenticated SignalR endpoint for real-time messaging. Connections join only the group for
/// the database profile resolved from their authenticated principal.
/// </summary>
[Authorize]
public sealed class MessagingHub : Hub<IMessagingClient>
{
    private readonly INotificationProfileGroupResolver _profileGroupResolver;

    /// <summary>Creates a messaging hub that resolves each connection's recipient profile.</summary>
    public MessagingHub(INotificationProfileGroupResolver profileGroupResolver)
    {
        _profileGroupResolver = profileGroupResolver;
    }

    /// <inheritdoc />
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
}

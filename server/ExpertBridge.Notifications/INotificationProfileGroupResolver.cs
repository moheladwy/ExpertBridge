// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Security.Claims;

namespace ExpertBridge.Notifications;

/// <summary>
/// Resolves the authenticated principal's database profile ID for recipient-scoped SignalR groups.
/// </summary>
public interface INotificationProfileGroupResolver
{
    /// <summary>
    /// Gets the profile ID associated with an authenticated principal.
    /// </summary>
    Task<string?> GetProfileIdAsync(ClaimsPrincipal principal, CancellationToken cancellationToken);
}

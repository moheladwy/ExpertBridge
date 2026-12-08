// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Security.Claims;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Api.Services;

/// <summary>
/// Resolves an authenticated Firebase principal to its database profile ID.
/// </summary>
public sealed class NotificationProfileGroupResolver : INotificationProfileGroupResolver
{
    private readonly ExpertBridgeDbContext _dbContext;

    /// <summary>
    /// Initializes a new instance of the <see cref="NotificationProfileGroupResolver"/> class.
    /// </summary>
    public NotificationProfileGroupResolver(ExpertBridgeDbContext dbContext)
    {
        _dbContext = dbContext;
    }

    /// <inheritdoc />
    public Task<string?> GetProfileIdAsync(ClaimsPrincipal principal, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(principal);

        return AuthorizationHelper.UsersForPrincipal(_dbContext, principal)
            .AsNoTracking()
            .Select(user => user.Profile != null ? user.Profile.Id : null)
            .FirstOrDefaultAsync(cancellationToken);
    }
}

// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Security.Claims;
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

        var email = principal.FindFirstValue(ClaimTypes.Email);
        if (string.IsNullOrEmpty(email))
        {
            return Task.FromResult<string?>(null);
        }

        return _dbContext.Users
            .AsNoTracking()
            .Where(user => user.Email == email)
            .Select(user => user.Profile != null ? user.Profile.Id : null)
            .FirstOrDefaultAsync(cancellationToken);
    }
}

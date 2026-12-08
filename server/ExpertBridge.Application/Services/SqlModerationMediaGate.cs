// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Application.Services;

/// <summary>Coordinates with cleanup and activation using PostgreSQL; deliberately not registered in any host.</summary>
public sealed class SqlModerationMediaGate : IModerationMediaGate
{
    /// <inheritdoc />
    public async Task<bool> CanTransitionAsync(ExpertBridgeDbContext db, ModerationMediaTransition transition,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(transition);
        // The command already owns content/reference row locks. Attachment/grant writers can own the key first
        // and then wait on a parent FK, and the finalizer owns keys before retiring rows. Never wait here.
        var keys = transition.RequiredKeys.ToArray();
        return await MediaPurgeStore.LockKeysAsync(db, keys, cancellationToken, wait: false) &&
            !await db.MediaPurgeReservations.AnyAsync(r => keys.Contains(r.Key), cancellationToken);
    }
}
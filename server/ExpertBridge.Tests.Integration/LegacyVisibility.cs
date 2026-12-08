// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>Seeds visibility the way pre-audit releases wrote it, for fixtures that need legacy (unknown) hides.</summary>
/// <remarks>
///     PostgreSQL now rejects a hide without a current deletion event for every ordinary writer, including the
///     superuser fixture. Only these seeds bypass row triggers, as the container superuser, for one transaction
///     (<c>session_replication_role</c> requires superuser, so a runtime login cannot do this). Production writes and
///     every audited test path still go through the guarded commands.
/// </remarks>
internal static class LegacyVisibility
{
    /// <summary>Marks a target deleted with no actor or current deletion event, like a pre-audit release.</summary>
    public static Task<int> HideAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind, string id) => WriteAsync(db,
        () => kind == ContentDeletionTargetKind.Post
            ? db.Posts.IgnoreQueryFilters().Where(p => p.Id == id && !p.IsDeleted)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsDeleted, true))
            : db.Comments.IgnoreQueryFilters().Where(c => c.Id == id && !c.IsDeleted)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.IsDeleted, true)));

    /// <summary>Runs a fixture write with row triggers bypassed for the enclosing (or a new) transaction.</summary>
    public static async Task<T> WriteAsync<T>(ExpertBridgeDbContext db, Func<Task<T>> write)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(write);
        var transaction = db.Database.CurrentTransaction is null ? await db.Database.BeginTransactionAsync() : null;
        try
        {
            await db.Database.ExecuteSqlRawAsync("SET LOCAL session_replication_role = replica");
            var result = await write();
            await db.Database.ExecuteSqlRawAsync("SET LOCAL session_replication_role = origin");
            if (transaction is not null) await transaction.CommitAsync();
            return result;
        }
        finally
        {
            if (transaction is not null) await transaction.DisposeAsync();
        }
    }
}

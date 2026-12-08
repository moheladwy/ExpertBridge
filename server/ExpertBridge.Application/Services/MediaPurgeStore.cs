// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities.Media;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace ExpertBridge.Application.Services;

/// <summary>PostgreSQL side of the S3 cleanup protocol. Storage must only be called after reservation returns.</summary>
public sealed class MediaPurgeStore(IDbContextFactory<ExpertBridgeDbContext> contextFactory)
{
    /// <summary>Finds candidate keys and pending requests. This read is advisory; reserve rechecks after locking.</summary>
    public async Task<string[]> FindWorkAsync(string bucket, DateTime cutoff, CancellationToken ct)
    {
        await using var db = await contextFactory.CreateDbContextAsync(ct);
        var references = ReadReferences(db, cutoff);
        var candidates = references.Where(r => !r.Protected).Select(r => r.Key)
            .Except(references.Where(r => r.Protected).Select(r => r.Key))
            .Except(db.MediaPurgeReservations.Select(r => r.Key));
        var pending = db.MediaPurgeReservations.Where(r => r.Bucket == bucket && r.ConfirmedAt == null).Select(r => r.Key);
        return await candidates.Union(pending).Where(key => key != "").OrderBy(key => key).ToArrayAsync(ct);
    }

    /// <summary>Reserves unprotected keys and resumes eligible pending work for the same bucket.</summary>
    public Task<string[]> ReserveAsync(string bucket, string[] keys, DateTime cutoff, CancellationToken ct) =>
        WithTransactionAsync(async db =>
        {
            await LockKeysAsync(db, keys, ct);
            var references = await ReadReferences(db, cutoff).Where(r => keys.Contains(r.Key)).ToArrayAsync(ct);
            var protectedKeys = references.Where(r => r.Protected).Select(r => r.Key).ToHashSet(StringComparer.Ordinal);
            var candidates = references.Where(r => !r.Protected).Select(r => r.Key).ToHashSet(StringComparer.Ordinal);
            var prior = await db.MediaPurgeReservations.Where(r => keys.Contains(r.Key)).ToDictionaryAsync(r => r.Key, ct);
            List<string> reserved = [];
            foreach (var key in keys.Distinct(StringComparer.Ordinal))
            {
                if (string.IsNullOrWhiteSpace(key) || protectedKeys.Contains(key))
                {
                    continue;
                }
                if (prior.TryGetValue(key, out var existing))
                {
                    if (existing.Bucket == bucket && existing.ConfirmedAt is null)
                    {
                        reserved.Add(key);
                    }
                }
                else if (candidates.Contains(key))
                {
                    db.MediaPurgeReservations.Add(new MediaPurgeReservation { Key = key, Bucket = bucket, ReservedAt = DateTime.UtcNow });
                    reserved.Add(key);
                }
            }
            await db.SaveChangesAsync(ct);
            return reserved.ToArray();
        }, ct);

    /// <summary>Atomically finalizes only keys explicitly acknowledged by storage, keeping their tombstones.</summary>
    public Task ConfirmAsync(string bucket, string[] keys, CancellationToken ct) => WithTransactionAsync(async db =>
    {
        await LockKeysAsync(db, keys, ct);
        var confirmed = await db.MediaPurgeReservations
            .Where(r => keys.Contains(r.Key) && r.Bucket == bucket && r.ConfirmedAt == null).ToArrayAsync(ct);
        if (confirmed.Length == 0)
        {
            return false;
        }

        var now = DateTime.UtcNow;
        var confirmedKeys = confirmed.Select(r => r.Key).ToArray();
        // DB writes are in the same transaction as the terminal state. No reference can activate these keys now.
        await RetireAsync(db.PostMedias, confirmedKeys, now, ct);
        await RetireAsync(db.CommentMedias, confirmedKeys, now, ct);
        await RetireAsync(db.ProfileMedias, confirmedKeys, now, ct);
        await RetireAsync(db.ChatMedias, confirmedKeys, now, ct);
        await RetireAsync(db.JobPostingMedias, confirmedKeys, now, ct);
        await RetireAsync(db.ProfileExperienceMedias, confirmedKeys, now, ct);
        await db.MediaGrants.IgnoreQueryFilters().Where(r => !r.IsDeleted && confirmedKeys.Contains(r.Key))
            .ExecuteUpdateAsync(s => s.SetProperty(r => r.IsDeleted, true).SetProperty(r => r.DeletedAt, now), ct);
        foreach (var reservation in confirmed)
        {
            reservation.ConfirmedAt = now;
        }
        await db.SaveChangesAsync(ct);
        return true;
    }, ct);

    internal static async Task<bool> LockKeysAsync(ExpertBridgeDbContext db, IEnumerable<string> keys, CancellationToken ct,
        bool wait = true)
    {
        // Never allow an implicit per-statement transaction to release locks before the protected write.
        if (db.Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("Media key locking requires a content transaction.");
        }
        foreach (var key in keys.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal))
        {
            if (wait)
            {
                await db.Database.ExecuteSqlAsync($"SELECT lock_media_object_key({key})", ct);
            }
            else if (!await db.Database.SqlQuery<bool>($"SELECT lock_media_object_key({key}, false) AS \"Value\"")
                .SingleAsync(ct))
            {
                return false;
            }
        }
        return true;
    }

    private static IQueryable<MediaReference> ReadReferences(ExpertBridgeDbContext db, DateTime cutoff) =>
        db.Database.SqlQuery<MediaReference>($"""
            SELECT "Key", "Protected" FROM "MediaPurgeAttachmentReferences"
            UNION ALL
            SELECT "Key", "GrantedAt" >= {cutoff} AS "Protected"
              FROM "MediaGrants" WHERE NOT "IsDeleted" AND "OnHold"
            """);
    // Activated grants just record that the upload grant was consumed; their attachment rows give live protection.
    private sealed record MediaReference(string Key, bool Protected);

    private static Task<int> RetireAsync<T>(IQueryable<T> media, string[] keys, DateTime now, CancellationToken ct)
        where T : MediaObject => media.IgnoreQueryFilters().Where(m => !m.IsDeleted && keys.Contains(m.Key))
        .ExecuteUpdateAsync(s => s.SetProperty(m => m.IsDeleted, true).SetProperty(m => m.DeletedAt, now), ct);

    private async Task<T> WithTransactionAsync<T>(Func<ExpertBridgeDbContext, Task<T>> action, CancellationToken ct)
    {
        await using var strategyDb = await contextFactory.CreateDbContextAsync(ct);
        return await strategyDb.Database.CreateExecutionStrategy().ExecuteAsync(async token =>
        {
            await using var db = await contextFactory.CreateDbContextAsync(token);
            await using var transaction = await db.Database.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted, token);
            var result = await action(db);
            // Both phases can be replayed after an ambiguous commit: pending rows are resumed and confirmed rows skipped.
            await transaction.CommitAsync(token);
            return result;
        }, ct);
    }
}

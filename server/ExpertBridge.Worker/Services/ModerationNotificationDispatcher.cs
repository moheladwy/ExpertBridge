using System.Data;
using ExpertBridge.Contract.Queries;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Models;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Worker.Services;

/// <summary>Materializes committed notices exactly once; their SignalR delivery is at least once on retry.</summary>
internal sealed class ModerationNotificationDispatcher(
    IDbContextFactory<ExpertBridgeDbContext> contexts,
    RecipientRealtimePublisher realtime,
    TimeProvider clock,
    ILogger<ModerationNotificationDispatcher> logger)
{
    private static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan SendTimeout = TimeSpan.FromSeconds(20);
    private const int BatchSize = 25;

    public async Task<int> DispatchPendingAsync(CancellationToken cancellationToken)
    {
        var claimed = 0;
        for (; claimed < BatchSize; claimed++)
        {
            var claim = await ClaimAsync(cancellationToken);
            if (claim is null) break;

            if (claim.Notification is { } notification)
            {
                try
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    // The typed SignalR proxy does not accept a cancellation token. Stop awaiting at shutdown
                    // or timeout; an uncertain publish can finish later and must be deduplicated by ID.
                    await realtime.SendNotificationAsync(notification.RecipientId, notification)
                        .WaitAsync(SendTimeout, clock, cancellationToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
                {
                    logger.LogWarning(ex, "Moderation notification {NotificationId} remains pending after realtime failure",
                        notification.Id);
                    continue;
                }
            }

            await using var db = await contexts.CreateDbContextAsync(cancellationToken);
            var completedAt = clock.GetUtcNow().UtcDateTime;
            // An expired lease can be taken over. Only its current owner can acknowledge delivery.
            await db.ModerationNotificationDeliveries
                .Where(d => d.AuditEventId == claim.AuditEventId && d.RecipientUserId == claim.RecipientUserId &&
                            d.Kind == claim.Kind && d.LeaseToken == claim.LeaseToken)
                .ExecuteUpdateAsync(set => set.SetProperty(d => d.CompletedAt, completedAt)
                    .SetProperty(d => d.LeaseToken, (Guid?)null)
                    .SetProperty(d => d.RetryAfter, (DateTime?)null), cancellationToken);
        }

        return claimed;
    }

    private async Task<Claim?> ClaimAsync(CancellationToken cancellationToken)
    {
        await using var strategyDb = await contexts.CreateDbContextAsync(cancellationToken);
        return await strategyDb.Database.CreateExecutionStrategy().ExecuteAsync(async ct =>
        {
            // A retry gets a fresh context. If COMMIT was ambiguous and succeeded, the persisted lease
            // makes the notice recoverable on its next due time without inserting another inbox row.
            await using var db = await contexts.CreateDbContextAsync(ct);
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
            var now = clock.GetUtcNow().UtcDateTime;
            var candidates = await db.Database.SqlQuery<PendingTransition>($"""
                SELECT e."Id" AS "AuditEventId", i."RecipientUserId", p."Id" AS "RecipientProfileId",
                       e."TargetKind", e."Action" AS "Kind", e."OccurredAt"
                FROM "ModerationTransitionIntents" i
                JOIN "ContentDeletionAuditEvents" e ON e."Id" = i."AuditEventId"
                JOIN "Users" u ON u."Id" = i."RecipientUserId" AND NOT u."IsDeleted"
                JOIN "Profiles" p ON p."UserId" = u."Id" AND NOT p."IsDeleted"
                LEFT JOIN "ModerationNotificationDeliveries" d ON d."AuditEventId" = i."AuditEventId"
                    AND d."RecipientUserId" = i."RecipientUserId" AND d."Kind" = e."Action"
                WHERE e."Action" IN ({(int)ContentDeletionAction.Delete}, {(int)ContentDeletionAction.Restore})
                  AND e."ActorType" IN ({(int)ContentDeletionActorType.Ai}, {(int)ContentDeletionActorType.Admin})
                  AND d."CompletedAt" IS NULL AND (d."RetryAfter" IS NULL OR d."RetryAfter" <= {now})
                ORDER BY COALESCE(d."RetryAfter", e."OccurredAt"), e."OccurredAt", i."AuditEventId"
                LIMIT 1 FOR UPDATE OF i SKIP LOCKED FOR SHARE OF u, p
                """).ToListAsync(ct);
            var candidate = candidates.SingleOrDefault();
            if (candidate is null) return null;

            // One committed intent (one recipient and one immutable action) per audit event. The distinct
            // namespace avoids collision with the ordinary GUID IDs used by the legacy pipeline.
            var notificationId = $"moderation-{candidate.AuditEventId:N}";
            // The first SELECT's snapshot can predate an acknowledgement or a just-committed lease.
            // Lock and recheck the receipt in a new READ COMMITTED statement before reclaiming it.
            var receipts = await db.ModerationNotificationDeliveries.FromSqlInterpolated($"""
                SELECT * FROM "ModerationNotificationDeliveries"
                WHERE "AuditEventId" = {candidate.AuditEventId} AND "RecipientUserId" = {candidate.RecipientUserId}
                    AND "Kind" = {(int)candidate.Kind}
                FOR UPDATE
                """).ToListAsync(ct);
            var delivery = receipts.SingleOrDefault();
            if (delivery?.CompletedAt is not null || delivery?.RetryAfter > now) return null;
            if (delivery is null)
            {
                delivery = new ModerationNotificationDelivery
                {
                    AuditEventId = candidate.AuditEventId, RecipientUserId = candidate.RecipientUserId,
                    Kind = candidate.Kind
                };
                db.ModerationNotificationDeliveries.Add(delivery);
                var message = Render(candidate.TargetKind, candidate.Kind);
                // Preserve the actual event time (the generic EF insert hook would stamp the dispatch time).
                // No target, reason, actor, sender, icon, or links go into the inbox.
                await db.Database.ExecuteSqlInterpolatedAsync($"""
                    INSERT INTO "Notifications" ("Id", "RecipientId", "Message", "IsRead", "CreatedAt")
                    VALUES ({notificationId}, {candidate.RecipientProfileId}, {message}, FALSE, {candidate.OccurredAt})
                    """, ct);
            }

            var token = Guid.NewGuid();
            delivery.LeaseToken = token;
            delivery.RetryAfter = now.Add(LeaseDuration);
            await db.SaveChangesAsync(ct);

            var dto = await db.Notifications.AsNoTracking()
                .Where(n => n.Id == notificationId && n.RecipientId == candidate.RecipientProfileId)
                .SelectNotificationResopnse().SingleOrDefaultAsync(ct);
            await transaction.CommitAsync(ct);

            // If regular retention already removed a read row, or the user's profile was replaced,
            // do not recreate or rebroadcast the old row to the wrong profile.
            var notification = dto is null ? null : new NotificationResponse
            {
                Id = dto.Id, RecipientId = dto.RecipientId, Message = dto.Message,
                CreatedAt = dto.CreatedAt, IsRead = dto.IsRead
            };
            return new Claim(candidate.AuditEventId, candidate.RecipientUserId, candidate.Kind, token, notification);
        }, cancellationToken);
    }

    private static string Render(ContentDeletionTargetKind target, ModerationNotificationKind kind) => (target, kind) switch
    {
        (ContentDeletionTargetKind.Post, ModerationNotificationKind.Removed) => "Moderation removed one of your posts.",
        (ContentDeletionTargetKind.Comment, ModerationNotificationKind.Removed) => "Moderation removed one of your comments.",
        (ContentDeletionTargetKind.Post, ModerationNotificationKind.Restored) => "Moderation restored one of your posts.",
        (ContentDeletionTargetKind.Comment, ModerationNotificationKind.Restored) => "Moderation restored one of your comments.",
        _ => throw new InvalidOperationException("Unknown audited moderation notification.")
    };

    private sealed record PendingTransition(Guid AuditEventId, string RecipientUserId, string RecipientProfileId,
        ContentDeletionTargetKind TargetKind, ModerationNotificationKind Kind, DateTime OccurredAt);

    private sealed record Claim(Guid AuditEventId, string RecipientUserId, ModerationNotificationKind Kind, Guid LeaseToken,
        NotificationResponse? Notification);
}

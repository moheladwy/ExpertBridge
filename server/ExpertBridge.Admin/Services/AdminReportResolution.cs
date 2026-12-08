using System.Globalization;
using System.Security.Claims;
using System.Threading.RateLimiting;
using ExpertBridge.Core.Entities;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Services;

/// <summary>
///     Guarded report-only Admin decision for a pending Post/Comment report: resolve it without changing content.
/// </summary>
/// <remarks>
///     This is not destructive, so it is not behind the manual-delete or restore readiness flags. It never writes content,
///     deletion pointers, audit events, manifests or notification intents. It keeps <c>IsNegative</c> unchanged: a
///     resolved violation report of a current AI deletion still carries the flag that deletion's exact restore link
///     requires, and a manual deletion's linked report is already resolved and is never offered. The reviewed PostgreSQL
///     row revision (<c>xmin</c>) is compared in the update, so a concurrent delete/restore or edit of the same report wins
///     and this action returns a conflict instead (and vice versa).
/// </remarks>
internal sealed class AdminReportResolution(AdminModerationAccess access, AdminRestoreLimiter limiter,
    IDbContextFactory<ExpertBridgeDbContext> factory, TimeProvider clock)
{
    internal async Task<AdminDeleteResult> ResolveAsync(ClaimsPrincipal caller, AdminReportResolveCandidate reviewed,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(reviewed);
        var adminId = await access.GetAuthorizedIdAsync(caller, ct);
        if (adminId is null) return new(403, "moderation_forbidden");
        if (!AdminDeletedContent.IsValidId(reviewed.ReportId) ||
            !uint.TryParse(reviewed.Revision, NumberStyles.None, CultureInfo.InvariantCulture, out _))
            return new(400, "invalid_report_review");

        // The same moderator-wide budget as the guarded delete and restore operations.
        using var permit = limiter.Acquire(adminId);
        if (!permit.IsAcquired)
            return new(429, "moderation_rate_limited", permit.TryGetMetadata(MetadataName.RetryAfter, out var retry)
                ? retry : TimeSpan.FromMinutes(1));

        await using var db = await factory.CreateDbContextAsync(ct);
        var now = clock.GetUtcNow().UtcDateTime;
        var changed = await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE "ModerationReports" SET "IsResolved" = true, "LastModified" = {now}
            WHERE "Id" = {reviewed.ReportId} AND xmin::text = {reviewed.Revision}
                AND "ContentType" IN ({ContentTypes.Post.ToString()}, {ContentTypes.Comment.ToString()})
                AND NOT "IsDeleted" AND NOT "IsResolved"
            """, ct);
        return changed == 1 ? new(204) : new(409, "report_state_conflict");
    }
}

internal sealed record AdminReportResolveCandidate(string ReportId, string Revision);

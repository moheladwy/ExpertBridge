using System.Globalization;
using System.Security.Claims;
using System.Threading.RateLimiting;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;

namespace ExpertBridge.Admin.Services;

/// <summary>Guarded server-side boundary used by the report-detail circuit; there is no public delete route.</summary>
internal sealed class AdminReportedContentDelete(AdminModerationAccess access, AdminRestoreReadiness readiness,
    AdminRestoreLimiter limiter, ModerationContentCommand command)
{
    internal async Task<AdminDeleteResult> DeleteAsync(ClaimsPrincipal caller, AdminReportDeleteCandidate reviewed,
        CancellationToken ct = default)
    {
        var adminId = await access.GetAuthorizedIdAsync(caller, ct);
        if (adminId is null) return new(403, "moderation_forbidden");
        if (!readiness.IsManualDeleteEnabled) return new(503, "manual_delete_disabled");

        var kind = (ContentDeletionTargetKind)reviewed.TargetKind;
        if (!AdminDeletedContent.IsValidId(reviewed.ReportId) || !AdminDeletedContent.IsValidId(reviewed.TargetId) ||
            !uint.TryParse(reviewed.Revision, NumberStyles.None, CultureInfo.InvariantCulture, out _) ||
            reviewed.Generation <= 0 || kind is not (ContentDeletionTargetKind.Post or ContentDeletionTargetKind.Comment))
            return new(400, "invalid_delete_review");

        using var permit = limiter.Acquire(adminId);
        if (!permit.IsAcquired)
            return new(429, "moderation_rate_limited", permit.TryGetMetadata(MetadataName.RetryAfter, out var retry)
                ? retry : TimeSpan.FromMinutes(1));

        var operation = AdminModerationOperation.Id("expertbridge-admin-report-delete-v1", adminId, kind.ToString(),
            reviewed.TargetId, reviewed.Generation.ToString(CultureInfo.InvariantCulture), reviewed.ReportId, reviewed.Revision);
        var outcome = await command.DeleteReportedAsync(kind, reviewed.TargetId, reviewed.Generation,
            TrustedModerationActor.FromAuthorizedAdmin(adminId), reviewed.ReportId, reviewed.Revision, operation, ct);
        return outcome.Status switch
        {
            ModerationContentStatus.Applied or ModerationContentStatus.Replayed => new(204),
            ModerationContentStatus.UnauthorizedActor => new(403, "moderation_forbidden"),
            ModerationContentStatus.StaleGeneration => new(409, "stale_generation"),
            ModerationContentStatus.NotFound or ModerationContentStatus.AlreadyDeleted or
                ModerationContentStatus.AuthorUnavailable or ModerationContentStatus.AncestryUnavailable =>
                new(409, "target_unavailable"),
            ModerationContentStatus.MediaUnavailable => new(409, "media_unavailable"),
            ModerationContentStatus.ReportStateConflict => new(409, "report_state_conflict"),
            ModerationContentStatus.OperationConflict => new(409, "operation_conflict"),
            _ => throw new InvalidOperationException($"Unexpected manual deletion outcome: {outcome.Status}")
        };
    }
}

internal sealed record AdminDeleteResult(int StatusCode, string? Code = null, TimeSpan? RetryAfter = null);

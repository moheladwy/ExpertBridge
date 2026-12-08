using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.RateLimiting;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;

namespace ExpertBridge.Admin.Services;

internal sealed class AdminRestoreReadiness(IConfiguration configuration, IModerationMediaObjectVerifier? verifier = null)
{
    // These are operator attestations, not runtime storage-policy or worker probes.
    internal bool IsEnabled => Flag("EnableRestore") && PrerequisitesMet;
    internal bool IsManualDeleteEnabled => Flag("EnableManualDelete") && PrerequisitesMet;

    private bool PrerequisitesMet => verifier is not null && Flag("ContentSchemaVerified") &&
        Flag("PrivateImmutableMediaVerified") && Flag("WorkerCutoverVerified") && Flag("ReportStateVerified") &&
        Flag("VisibilityAndInteractionGatesVerified");

    private bool Flag(string key) => bool.TryParse(configuration[$"AdminModeration:{key}"], out var set) && set;
}

/// <summary>One moderator-wide budget across target kinds and guarded delete/restore callers on this host.</summary>
internal sealed class AdminRestoreLimiter : IDisposable
{
    private readonly PartitionedRateLimiter<string> _limiter = PartitionedRateLimiter.Create<string, string>(id =>
        RateLimitPartition.GetFixedWindowLimiter(id, _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 10, Window = TimeSpan.FromMinutes(1), AutoReplenishment = true, QueueLimit = 0
        }));

    internal RateLimitLease Acquire(string id) => _limiter.AttemptAcquire(id);
    public void Dispose() => _limiter.Dispose();
}

internal sealed class AdminContentRestore(AdminModerationAccess access, AdminRestoreReadiness readiness,
    AdminRestoreLimiter limiter, ModerationContentCommand command)
{
    internal Task<AdminRestoreResult> RestoreAsync(ClaimsPrincipal caller, ContentDeletionTargetKind kind, string id,
        Guid expected, CancellationToken ct = default) => RestoreAsync(caller, kind, id, expected, null, ct);

    internal Task<AdminRestoreResult> RestoreReportedAsync(ClaimsPrincipal caller, AdminReportRestoreCandidate expected,
        CancellationToken ct = default) => RestoreAsync(caller, (ContentDeletionTargetKind)expected.TargetKind,
        expected.TargetId, expected.DeletionEventId, expected, ct);

    private async Task<AdminRestoreResult> RestoreAsync(ClaimsPrincipal caller, ContentDeletionTargetKind kind, string id,
        Guid expected, AdminReportRestoreCandidate? report, CancellationToken ct)
    {
        var adminId = await access.GetAuthorizedIdAsync(caller, ct);
        if (adminId is null) return new(403, "moderation_forbidden");
        if (!AdminDeletedContent.IsValidId(id) || expected == Guid.Empty ||
            kind is not (ContentDeletionTargetKind.Post or ContentDeletionTargetKind.Comment)) return new(400, "invalid_restore_request");
        if (!readiness.IsEnabled) return new(503, "restore_disabled");

        using var permit = limiter.Acquire(adminId);
        if (!permit.IsAcquired)
            return new(429, "restore_rate_limited", permit.TryGetMetadata(MetadataName.RetryAfter, out var retry)
                ? retry : TimeSpan.FromMinutes(1));

        // The exact actor, target and delete event define one logical operation. A report view also binds the
        // reviewed report revision. A structured tuple avoids separator collisions and survives host restarts.
        string[] operationKey = report is null ? [
            "expertbridge-admin-restore-v1", adminId, kind.ToString(), id, expected.ToString("D")
        ] : [
            "expertbridge-admin-report-restore-v1", adminId, kind.ToString(), id, expected.ToString("D"), report.ReportId, report.Revision
        ];
        var operation = AdminModerationOperation.Id(operationKey);
        var actor = TrustedModerationActor.FromAuthorizedAdmin(adminId);
        var outcome = report is null
            ? await command.RestoreAsync(kind, id, expected, actor, "admin-restore", operation, ct)
            : await command.RestoreReportedAsync(kind, id, expected, actor, "admin-restore", operation,
                report.ReportId, report.Revision, ct);
        return outcome.Status switch
        {
            ModerationContentStatus.Applied or ModerationContentStatus.Replayed => new(204),
            ModerationContentStatus.NotFound => new(404, "target_not_found"),
            ModerationContentStatus.StaleDeletion => new(409, "stale_deletion"),
            ModerationContentStatus.NotRestorable => new(409, "deletion_not_restorable"),
            ModerationContentStatus.AuthorUnavailable => new(409, "author_unavailable"),
            ModerationContentStatus.AncestryUnavailable => new(409, "ancestry_unavailable"),
            ModerationContentStatus.MediaUnavailable => new(409, "media_unavailable"),
            ModerationContentStatus.OperationConflict => new(409, "operation_conflict"),
            ModerationContentStatus.ReportStateConflict => new(409, "report_state_conflict"),
            ModerationContentStatus.UnauthorizedActor => new(403, "moderation_forbidden"),
            _ => throw new InvalidOperationException($"Unexpected restore outcome: {outcome.Status}")
        };
    }
}

internal sealed record AdminRestoreResult(int StatusCode, string? Code = null, TimeSpan? RetryAfter = null);

internal static class AdminModerationOperation
{
    internal static Guid Id(params string[] fields)
    {
        var hash = SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(fields));
        return new Guid(hash.AsSpan(0, 16));
    }
}

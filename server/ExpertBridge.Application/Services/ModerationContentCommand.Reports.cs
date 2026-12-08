using System.Globalization;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Application.Services;

public sealed partial class ModerationContentCommand
{
    /// <summary>Hide an effectively visible item and resolve its exact reviewed report as a violation.</summary>
    public Task<ModerationContentResult> DeleteReportedAsync(ContentDeletionTargetKind kind, string targetId,
        long expectedGeneration, TrustedModerationActor actor, string reportId, string reportRevision, Guid operationId,
        CancellationToken cancellationToken = default)
    {
        const string reason = ContentDeletionAuditEvent.ManualReportDeletionReasonCode;
        Validate(kind, targetId, actor, reason, operationId);
        if (actor.Type != ContentDeletionActorType.Admin)
        {
            return Task.FromResult(new ModerationContentResult(ModerationContentStatus.UnauthorizedActor));
        }
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(expectedGeneration);
        ArgumentException.ThrowIfNullOrWhiteSpace(reportId);
        if (!uint.TryParse(reportRevision, NumberStyles.None, CultureInfo.InvariantCulture, out _))
        {
            throw new ArgumentException("Supply the report row revision shown at review.", nameof(reportRevision));
        }
        return ExecuteAsync(new Operation(kind, targetId, actor, reason, operationId, expectedGeneration, null,
            ExpectedReport: new(reportId, reportRevision)), cancellationToken);
    }

    // A report can be the reviewed basis of a deletion while it is pending, or resolved as clean (an AI pass or a
    // restored deletion). A report already resolved as a violation is never reused.
    private static Task<bool> IsPendingReportAsync(ExpertBridgeDbContext db, Operation operation, TargetState target,
        ReportRevision report, CancellationToken ct) => db.Database.SqlQuery<bool>($"""
        SELECT EXISTS (SELECT 1 FROM "ModerationReports"
            WHERE "Id" = {report.ReportId} AND xmin::text = {report.Revision}
                AND "ContentType" = {ReportContentType(operation.Kind).ToString()} AND "ContentId" = {operation.TargetId}
                AND "AuthorId" = {target.AuthorId} AND NOT "IsDeleted" AND NOT ("IsResolved" AND "IsNegative")) AS "Value"
        """).SingleAsync(ct);

    private static async Task<DeletionReportLink?> ReadDeletionReportAsync(ExpertBridgeDbContext db, Guid deletion,
        Operation operation, TargetState target, CancellationToken ct)
    {
        var type = ReportContentType(operation.Kind).ToString();
        // Both sources use the exact current deletion receipt, never report shape or time. The manual receipt
        // is append-only; lock the AI decision until commit. Keep a broken link distinct from no link.
        var ai = await db.Database.SqlQuery<DeletionReportLink>($"""
            SELECT d."TargetKind", d."TargetId", d."Generation", {(int)ContentDeletionActorType.Ai} AS "ActorType",
                d."ReportId", r.xmin::text AS "Revision"
            FROM "AiModerationDecisions" d LEFT JOIN "ModerationReports" r ON r."Id" = d."ReportId"
                AND r."ContentType" = {type} AND r."ContentId" = {operation.TargetId}
                AND r."AuthorId" = {target.AuthorId} AND r."ReportedBy" = {ReportedBy.Ai.ToString()}
                AND NOT r."IsDeleted" AND r."IsNegative"
            WHERE d."DeletionEventId" = {deletion}
            FOR SHARE OF d
            """).SingleOrDefaultAsync(ct);
        var manual = await db.Database.SqlQuery<DeletionReportLink>($"""
            SELECT a."TargetKind", a."TargetId", i."ObservedGeneration" AS "Generation", a."ActorType",
                a."LinkedModerationReportId" AS "ReportId", r.xmin::text AS "Revision"
            FROM "ContentDeletionAuditEvents" a JOIN "ModerationTransitionIntents" i ON i."AuditEventId" = a."Id"
            LEFT JOIN "ModerationReports" r ON r."Id" = a."LinkedModerationReportId"
                AND a."Action" = {(int)ContentDeletionAction.Delete} AND a."LinkedModerationReportRevision" IS NOT NULL
                AND r."ContentType" = {type} AND r."ContentId" = {operation.TargetId} AND r."AuthorId" = {target.AuthorId}
                AND NOT r."IsDeleted" AND r."IsResolved" AND r."IsNegative"
            WHERE a."Id" = {deletion} AND a."Reason" = {ContentDeletionAuditEvent.ManualReportDeletionReasonCode}
            """).SingleOrDefaultAsync(ct);
        return ai is not null && manual is not null ? manual with { Revision = null } : ai ?? manual;
    }

    private static async Task<bool> UpdateLinkedReportAsync(ExpertBridgeDbContext db, Operation operation,
        TargetState target, ReportRevision report, bool manualRestore, DateTime now, CancellationToken ct)
    {
        var deleting = operation.Action == ContentDeletionAction.Delete;
        // xmin detects even a concurrent bulk edit that did not touch LastModified. A mismatch rolls back
        // the content, audit, manifest and outbox writes in the same transaction.
        return await db.Database.ExecuteSqlInterpolatedAsync($"""
            UPDATE "ModerationReports" SET "IsResolved" = true, "IsNegative" = {deleting}, "LastModified" = {now}
            WHERE "Id" = {report.ReportId} AND xmin::text = {report.Revision}
                AND "ContentType" = {ReportContentType(operation.Kind).ToString()} AND "ContentId" = {operation.TargetId}
                AND "AuthorId" = {target.AuthorId} AND NOT "IsDeleted"
                AND CASE WHEN {deleting} THEN NOT ("IsResolved" AND "IsNegative")
                    ELSE "IsNegative" AND (CASE WHEN {manualRestore} THEN "IsResolved"
                        ELSE "ReportedBy" = {ReportedBy.Ai.ToString()} END) END
            """, ct) == 1;
    }

    private static ContentTypes ReportContentType(ContentDeletionTargetKind kind) =>
        kind == ContentDeletionTargetKind.Post ? ContentTypes.Post : ContentTypes.Comment;

    private sealed record DeletionReportLink(int TargetKind, string TargetId, long Generation, int? ActorType,
        string? ReportId, string? Revision);
    private sealed record ReportRevision(string ReportId, string Revision);
}

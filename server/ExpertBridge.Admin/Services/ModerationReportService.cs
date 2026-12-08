// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Security.Claims;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Services;

// Post/Comment reads, plus their candidates for the guarded Admin decisions. Content-changing report writes belong
// exclusively to the audited moderation command; AdminReportResolution only resolves a pending report in place.
internal sealed class ModerationReportService(AdminModerationAccess access, IDbContextFactory<ExpertBridgeDbContext> factory,
    AdminRestoreReadiness readiness)
{
    internal async Task<AdminReportDeleteCandidate?> ReadDeleteCandidateAsync(ClaimsPrincipal caller, string reportId,
        CancellationToken ct = default)
    {
        if (await access.GetAuthorizedIdAsync(caller, ct) is null || !readiness.IsManualDeleteEnabled ||
            !AdminDeletedContent.IsValidId(reportId)) return null;

        await using var db = await factory.CreateDbContextAsync(ct);
        // Use the effective public visibility queries (including author, thread and ancestor availability).
        // Never load bodies or attachments here, even when the candidate is currently visible.
        var report = db.Database.SqlQuery<PendingReport>($"""
            SELECT "Id" AS "ReportId", "ContentType", "ContentId", "AuthorId", xmin::text AS "Revision"
            FROM "ModerationReports" WHERE "Id" = {reportId} AND NOT "IsDeleted" AND NOT ("IsResolved" AND "IsNegative")
            """);
        var posts = from r in report
            where r.ContentType == ContentTypes.Post.ToString()
            join p in db.PublicPosts() on new { r.ContentId, r.AuthorId } equals new { ContentId = p.Id, p.AuthorId }
            select new { TargetKind = (int)ContentDeletionTargetKind.Post, TargetId = p.Id,
                Generation = p.ModerationGeneration, r.ReportId, r.Revision };
        var comments = from r in report
            where r.ContentType == ContentTypes.Comment.ToString()
            join c in db.PublicComments() on new { r.ContentId, r.AuthorId } equals new { ContentId = c.Id, c.AuthorId }
            select new { TargetKind = (int)ContentDeletionTargetKind.Comment, TargetId = c.Id,
                Generation = c.ModerationGeneration, r.ReportId, r.Revision };
        return await posts.Concat(comments).Select(r => new AdminReportDeleteCandidate(r.TargetKind, r.TargetId,
            r.Generation, r.ReportId, r.Revision)).SingleOrDefaultAsync(ct);
    }

    internal async Task<AdminReportRestoreCandidate?> ReadRestoreCandidateAsync(ClaimsPrincipal caller, string reportId,
        CancellationToken ct = default)
    {
        if (await access.GetAuthorizedIdAsync(caller, ct) is null || !readiness.IsEnabled ||
            !AdminDeletedContent.IsValidId(reportId)) return null;

        await using var db = await factory.CreateDbContextAsync(ct);
        // Only metadata for the exact current, linked deletion. The write command rechecks these facts under locks.
        return await db.Database.SqlQuery<AdminReportRestoreCandidate>($"""
            WITH linked AS (
                SELECT "TargetKind", "TargetId", "Generation", "DeletionEventId", "ReportId", {(int)ContentDeletionActorType.Ai} AS "ActorType"
                FROM "AiModerationDecisions" WHERE "ReportId" = {reportId} AND "DeletionEventId" IS NOT NULL
                UNION ALL
                SELECT a."TargetKind", a."TargetId", i."ObservedGeneration", a."Id", a."LinkedModerationReportId", a."ActorType"
                FROM "ContentDeletionAuditEvents" a JOIN "ModerationTransitionIntents" i ON i."AuditEventId" = a."Id"
                WHERE a."LinkedModerationReportId" = {reportId} AND a."Reason" = {ContentDeletionAuditEvent.ManualReportDeletionReasonCode}
            )
            SELECT d."TargetKind", d."TargetId", d."DeletionEventId", d."ReportId", r.xmin::text AS "Revision"
            FROM "ModerationReports" r JOIN linked d ON d."ReportId" = r."Id"
            JOIN "ContentDeletionAuditEvents" e ON e."Id" = d."DeletionEventId"
                AND e."TargetKind" = d."TargetKind" AND e."TargetId" = d."TargetId"
            JOIN "ModerationTransitionIntents" i ON i."AuditEventId" = e."Id" AND i."ObservedGeneration" = d."Generation"
            JOIN "ContentDeletionMediaManifests" m ON m."DeletionEventId" = e."Id"
            WHERE r."Id" = {reportId} AND NOT r."IsDeleted" AND r."IsNegative"
                AND r."ContentId" = d."TargetId" AND e."Action" = {(int)ContentDeletionAction.Delete} AND e."ActorType" = d."ActorType"
                AND ((d."ActorType" = {(int)ContentDeletionActorType.Ai} AND r."ReportedBy" = {ReportedBy.Ai.ToString()})
                    OR (d."ActorType" = {(int)ContentDeletionActorType.Admin} AND r."IsResolved"))
                AND NOT EXISTS (SELECT 1 FROM "ContentDeletionAuditEvents" restore WHERE restore."RestoresDeletionEventId" = e."Id")
                AND (
                    (d."TargetKind" = {(int)ContentDeletionTargetKind.Post} AND r."ContentType" = {ContentTypes.Post.ToString()}
                        AND EXISTS (SELECT 1 FROM "Posts" p WHERE p."Id" = d."TargetId" AND p."AuthorId" = r."AuthorId"
                            AND p."IsDeleted" AND p."DeletedBy" = d."ActorType"
                            AND p."CurrentDeletionEventId" = e."Id" AND p."ModerationGeneration" = d."Generation"))
                    OR (d."TargetKind" = {(int)ContentDeletionTargetKind.Comment} AND r."ContentType" = {ContentTypes.Comment.ToString()}
                        AND EXISTS (SELECT 1 FROM "Comments" c WHERE c."Id" = d."TargetId" AND c."AuthorId" = r."AuthorId"
                            AND c."IsDeleted" AND c."DeletedBy" = d."ActorType"
                            AND c."CurrentDeletionEventId" = e."Id" AND c."ModerationGeneration" = d."Generation"))
                )
            """).SingleOrDefaultAsync(ct);
    }

    private sealed record PendingReport(string ReportId, string ContentType, string ContentId, string AuthorId, string Revision);

    /// <summary>A pending Post/Comment report that can be resolved without a content change, with its reviewed revision.</summary>
    internal async Task<AdminReportResolveCandidate?> ReadResolveCandidateAsync(ClaimsPrincipal caller, string reportId,
        CancellationToken ct = default)
    {
        if (await access.GetAuthorizedIdAsync(caller, ct) is null || !AdminDeletedContent.IsValidId(reportId)) return null;

        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.Database.SqlQuery<AdminReportResolveCandidate>($"""
            SELECT "Id" AS "ReportId", xmin::text AS "Revision" FROM "ModerationReports"
            WHERE "Id" = {reportId} AND "ContentType" IN ({ContentTypes.Post.ToString()}, {ContentTypes.Comment.ToString()})
                AND NOT "IsDeleted" AND NOT "IsResolved"
            """).SingleOrDefaultAsync(ct);
    }

    internal async Task<JobReportChange> UpdateJobReportAsync(ClaimsPrincipal caller, ModerationReport expected, bool toggleFlag)
    {
        if (await access.GetAuthorizedIdAsync(caller) is null) return JobReportChange.Denied;
        if (expected.ContentType != ContentTypes.JobPosting) return JobReportChange.Blocked;
        await using var strategyDb = await factory.CreateDbContextAsync();
        var now = DateTime.UtcNow;
        return await strategyDb.Database.CreateExecutionStrategy().ExecuteAsync(async () =>
        {
            await using var db = await factory.CreateDbContextAsync();
            await using var tx = await db.Database.BeginTransactionAsync();
            var matching = db.ModerationReports.Where(r => r.Id == expected.Id && r.ContentType == ContentTypes.JobPosting &&
                r.ContentId == expected.ContentId && r.AuthorId == expected.AuthorId && r.IsNegative == expected.IsNegative &&
                r.IsResolved == expected.IsResolved && r.LastModified == expected.LastModified);
            var changed = toggleFlag
                ? await matching.ExecuteUpdateAsync(s => s.SetProperty(r => r.IsResolved, true)
                    .SetProperty(r => r.IsNegative, !expected.IsNegative).SetProperty(r => r.LastModified, now))
                : await matching.ExecuteUpdateAsync(s => s.SetProperty(r => r.IsResolved, !expected.IsResolved)
                    .SetProperty(r => r.LastModified, now));
            if (changed != 1) return JobReportChange.Blocked;

            var restored = false;
            if (toggleFlag)
            {
                var job = db.JobPostings.IgnoreQueryFilters().Where(job => job.Id == expected.ContentId);
                var jobChanged = await job.Where(j => j.IsDeleted == expected.IsNegative)
                    .ExecuteUpdateAsync(s => s.SetProperty(j => j.IsDeleted, !expected.IsNegative));
                if (jobChanged != 1)
                {
                    // A concurrently missing or changed target cannot be inferred from the report flags.
                    if (!await job.AnyAsync(j => j.IsDeleted == !expected.IsNegative)) return JobReportChange.Blocked;
                }
                restored = expected.IsNegative && jobChanged == 1;
            }
            await tx.CommitAsync();
            return restored ? JobReportChange.Restored : JobReportChange.Updated;
        });
    }
}

internal enum JobReportChange { Denied, Blocked, Updated, Restored }

internal sealed record AdminReportRestoreCandidate(int TargetKind, string TargetId, Guid DeletionEventId,
    string ReportId, string Revision);

internal sealed record AdminReportDeleteCandidate(int TargetKind, string TargetId, long Generation,
    string ReportId, string Revision);

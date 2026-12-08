// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.ModerationReports;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>Hides content only through the production moderation entry points.</summary>
internal static class ModerationTestHides
{
    /// <summary>A rejected versioned AI decision for the exact revision.</summary>
    public static Task<ModerationContentResult> AiAsync(ModerationContentCommand command, ContentDeletionTargetKind kind,
        string id, long generation, TrustedModerationActor actor, CancellationToken ct = default) =>
        command.ApplyAiDecisionAsync(kind, id, generation, DateTimeOffset.UtcNow.AddMinutes(5), actor, true, new(), ct);

    /// <summary>An Admin report-detail delete of the exact revision, resolving a fresh pending user report.</summary>
    public static async Task<ModerationContentResult> AdminAsync(PostgresFixture database, ModerationContentCommand command,
        ContentDeletionTargetKind kind, string id, long generation, TrustedModerationActor actor, Guid? operation = null,
        CancellationToken ct = default)
    {
        var (reportId, revision) = await AddPendingReportAsync(database, kind, id, ct);
        return await command.DeleteReportedAsync(kind, id, generation, actor, reportId, revision,
            operation ?? Guid.NewGuid(), ct);
    }

    /// <summary>Adds an unresolved user report for the target's current author and returns its row revision.</summary>
    public static async Task<(string Id, string Revision)> AddPendingReportAsync(PostgresFixture database,
        ContentDeletionTargetKind kind, string id, CancellationToken ct = default)
    {
        await using var db = database.CreateContext();
        var post = kind == ContentDeletionTargetKind.Post;
        var report = new ModerationReport
        {
            ContentId = id, ContentType = post ? ContentTypes.Post : ContentTypes.Comment, Reason = "reported",
            ReportedBy = ReportedBy.User, AuthorId = post
                ? await db.Posts.IgnoreQueryFilters().Where(p => p.Id == id).Select(p => p.AuthorId).SingleAsync(ct)
                : await db.Comments.IgnoreQueryFilters().Where(c => c.Id == id).Select(c => c.AuthorId).SingleAsync(ct)
        };
        db.ModerationReports.Add(report);
        await db.SaveChangesAsync(ct);
        var revision = await db.Database.SqlQuery<string>($"""
            SELECT xmin::text AS "Value" FROM "ModerationReports" WHERE "Id" = {report.Id}
            """).SingleAsync(ct);
        return (report.Id, revision);
    }
}

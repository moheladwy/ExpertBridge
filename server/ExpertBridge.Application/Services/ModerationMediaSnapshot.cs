// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Diagnostics.CodeAnalysis;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Application.Services;

internal sealed record ModerationMediaSnapshot(ModerationAttachment[] Direct, string[] RequiredKeys)
{
    public static async Task<string[]> ReadKeysAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind, string id,
        CancellationToken ct) => (await ReadAsync(db, kind, id, await ReadThreadAsync(db, kind, id, ct), false, ct)).RequiredKeys;

    /// <summary>The hidden target's own active attachments, or null when one of them is already lost.</summary>
    /// <remarks>
    /// A hide takes no thread, attachment or key locks and never probes storage, so a busy writer, cleaner or bucket
    /// cannot keep harmful content public. The caller's target row lock blocks new attachment inserts until commit;
    /// a restore re-verifies every exposed object and compares this manifest under its own locks. A reserved or
    /// tombstoned key is never protected by a manifest: the absent manifest makes the deletion non-restorable.
    /// </remarks>
    public static async Task<ModerationAttachment[]?> ReadHideManifestAsync(ExpertBridgeDbContext db,
        ContentDeletionTargetKind kind, string id, CancellationToken ct)
    {
        var rows = await (kind == ContentDeletionTargetKind.Post
            ? db.Database.SqlQuery<AttachmentRow>($"""
                SELECT "Id", "Key", "IsDeleted", "PostId" AS "ParentId"
                FROM "PostMedias" WHERE "PostId" = {id} AND NOT "IsDeleted"
                """)
            : db.Database.SqlQuery<AttachmentRow>($"""
                SELECT "Id", "Key", "IsDeleted", "CommentId" AS "ParentId"
                FROM "CommentMedias" WHERE "CommentId" = {id} AND NOT "IsDeleted"
                """)).ToArrayAsync(ct);
        var keys = rows.Select(r => r.Key).ToArray();
        if (keys.Any(string.IsNullOrWhiteSpace) ||
            await db.MediaPurgeReservations.AnyAsync(r => keys.Contains(r.Key), ct))
        {
            return null;
        }
        return rows.OrderBy(r => r.Id, StringComparer.Ordinal).Select(r => new ModerationAttachment(r.Id, r.Key)).ToArray();
    }

    public static async Task<ModerationMediaSnapshot?> LockAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind,
        string id, CancellationToken ct)
    {
        var thread = await ReadThreadAsync(db, kind, id, ct);
        var ids = thread.Select(row => row.Id).ToArray();
        if (ids.Length > 0)
        {
            // Include hidden and invalid branches. A concurrent reactivation or reparenting cannot silently
            // expand the set this operation exposes. The target is already FOR UPDATE in the command.
            var locked = await db.Database.SqlQuery<string>($"""
                SELECT "Id" AS "Value" FROM "Comments" WHERE "Id" = ANY({ids}) ORDER BY "Id" FOR UPDATE NOWAIT
                """).ToArrayAsync(ct);
            if (locked.Length != ids.Length)
            {
                return null;
            }
        }

        // READ COMMITTED: catch descendants inserted/moved in between discovery and the row locks. Once these
        // locks are held, adding another child requires a parent FK key-share lock and must wait for commit.
        thread = await ReadThreadAsync(db, kind, id, ct);
        if (thread.Length != ids.Length || !ids.ToHashSet(StringComparer.Ordinal).SetEquals(thread.Select(row => row.Id)))
        {
            return null;
        }
        return await ReadAsync(db, kind, id, thread, true, ct);
    }

    private static Task<CommentRow[]> ReadThreadAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind, string id,
        CancellationToken ct) => (kind == ContentDeletionTargetKind.Post
        ? db.Database.SqlQuery<CommentRow>($"""
            SELECT "Id", "PostId", "JobPostingId", "ParentCommentId", "IsDeleted" FROM "Comments" WHERE "PostId" = {id}
            """)
        : db.Database.SqlQuery<CommentRow>($"""
            WITH RECURSIVE tree("Id") AS (
                SELECT "Id" FROM "Comments" WHERE "Id" = {id}
                UNION
                SELECT c."Id" FROM "Comments" c JOIN tree ON c."ParentCommentId" = tree."Id"
            )
            SELECT c."Id", c."PostId", c."JobPostingId", c."ParentCommentId", c."IsDeleted"
            FROM "Comments" c JOIN tree ON c."Id" = tree."Id"
            """)).ToArrayAsync(ct);

    private static async Task<ModerationMediaSnapshot> ReadAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind,
        string id, CommentRow[] thread, bool locked, CancellationToken ct)
    {
        var post = kind == ContentDeletionTargetKind.Post;
        var commentIds = ExposedComments(post, id, thread);
        if (!post)
        {
            commentIds.Add(id);
        }
        var comments = commentIds.ToArray();
        // Lock even inactive media rows against activation or reparenting. Insert uses the content FK, while
        // UPDATE can take the media row first. NOWAIT prevents waiting behind a writer that needs our parent/key.
        var commentRows = comments.Length == 0 ? [] : await (locked
            ? db.Database.SqlQuery<AttachmentRow>($"""
                SELECT "Id", "Key", "IsDeleted", "CommentId" AS "ParentId"
                FROM "CommentMedias" WHERE "CommentId" = ANY({comments}) FOR SHARE NOWAIT
                """)
            : db.Database.SqlQuery<AttachmentRow>($"""
                SELECT "Id", "Key", "IsDeleted", "CommentId" AS "ParentId"
                FROM "CommentMedias" WHERE "CommentId" = ANY({comments}) AND NOT "IsDeleted"
                """)).ToArrayAsync(ct);
        var postRows = !post ? [] : await (locked
            ? db.Database.SqlQuery<AttachmentRow>($"""
                SELECT "Id", "Key", "IsDeleted", "PostId" AS "ParentId"
                FROM "PostMedias" WHERE "PostId" = {id} FOR SHARE NOWAIT
                """)
            : db.Database.SqlQuery<AttachmentRow>($"""
                SELECT "Id", "Key", "IsDeleted", "PostId" AS "ParentId"
                FROM "PostMedias" WHERE "PostId" = {id} AND NOT "IsDeleted"
                """)).ToArrayAsync(ct);
        var direct = (post ? postRows : commentRows.Where(r => r.ParentId == id)).Where(r => !r.IsDeleted)
            .OrderBy(r => r.Id, StringComparer.Ordinal).Select(r => new ModerationAttachment(r.Id, r.Key)).ToArray();
        var keys = postRows.Concat(commentRows).Where(r => !r.IsDeleted).Select(r => r.Key)
            .Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
        return new(direct, keys);
    }

    private static HashSet<string> ExposedComments(bool post, string id, CommentRow[] thread)
    {
        var exposed = new HashSet<string>(StringComparer.Ordinal);
        var root = post ? null : thread.SingleOrDefault(r => r.Id == id);
        if (!post && root is null)
        {
            return exposed;
        }
        var postId = post ? id : root!.PostId;
        var jobId = root?.JobPostingId;
        var children = thread.Where(r => !r.IsDeleted && r.Id != root?.Id && r.PostId == postId && r.JobPostingId == jobId)
            .ToLookup(r => r.ParentCommentId, StringComparer.Ordinal);
        var work = new Queue<CommentRow>(children[post ? null : id]);
        while (work.TryDequeue(out var row))
        {
            if (!exposed.Add(row.Id))
            {
                continue;
            }
            foreach (var child in children[row.Id])
            {
                work.Enqueue(child);
            }
        }
        return exposed;
    }

    [SuppressMessage("Performance", "CA1812", Justification = "EF Core materializes this SQL projection.")]
    private sealed record AttachmentRow(string Id, string Key, bool IsDeleted, string ParentId);

    [SuppressMessage("Performance", "CA1812", Justification = "EF Core materializes this SQL projection.")]
    private sealed record CommentRow(string Id, string? PostId, string? JobPostingId, string? ParentCommentId, bool IsDeleted);
}

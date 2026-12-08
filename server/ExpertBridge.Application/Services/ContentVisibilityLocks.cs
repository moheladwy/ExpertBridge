using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;

namespace ExpertBridge.Application.Services;

/// <summary>Holds the rows that determine effective visibility through a content mutation's commit.</summary>
public static class ContentVisibilityLocks
{
    /// <summary>Runs a non-idempotent, scoped mutation once; never replay a vote toggle after an ambiguous commit.</summary>
    public static Task<T> CommitAsync<T>(ExpertBridgeDbContext db, Func<Task<T>> mutate) =>
        new SingleAttemptStrategy(db).ExecuteAsync(async () =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync();
            var result = await mutate();
            await transaction.CommitAsync();
            return result;
        });

    /// <summary>Locks the comment, its author, thread and ancestor chain in the moderation command's order.</summary>
    public static async Task<CommentState?> LockPublicCommentAsync(ExpertBridgeDbContext db, string id)
    {
        if (!await db.PublicComments().AnyAsync(c => c.Id == id)) return null;
        var row = await db.Database.SqlQuery<CommentState>($"""
            SELECT "AuthorId", "PostId", "JobPostingId", "ParentCommentId"
            FROM "Comments" WHERE "Id" = {id} AND NOT "IsDeleted" FOR UPDATE
            """).SingleOrDefaultAsync();
        if (row is null || await LockLiveAuthorAsync(db, row.AuthorId, default, true) is null ||
            !await HasLiveAncestryAsync(db, id, row, default, true)) return null;
        return row;
    }

    /// <summary>Locks a thread and its current public author. Vote toggles take an exclusive post lock.</summary>
    public static async Task<bool> LockPublicThreadAsync(ExpertBridgeDbContext db, string? postId, string? jobId,
        bool exclusivePost = false)
    {
        if ((postId is null) == (jobId is null)) return false;
        var author = exclusivePost
            ? await db.Database.SqlQuery<string>($"""
                SELECT "AuthorId" AS "Value" FROM "Posts" WHERE "Id" = {postId} AND NOT "IsDeleted" FOR UPDATE
                """).SingleOrDefaultAsync()
            : await LockLiveThreadAsync(db, postId, jobId, default);
        return author is not null && await LockLiveAuthorAsync(db, author, default, true) is not null;
    }

    /// <summary>Locks a currently available profile and application user.</summary>
    public static async Task<bool> LockPublicAuthorAsync(ExpertBridgeDbContext db, string profileId) =>
        await LockLiveAuthorAsync(db, profileId, default, true) is not null;

    private static Task<string?> LockLiveThreadAsync(ExpertBridgeDbContext db, string? postId, string? jobId,
        CancellationToken ct) => (postId is not null
        ? db.Database.SqlQuery<string>($"""
            SELECT "AuthorId" AS "Value" FROM "Posts" WHERE "Id" = {postId} AND NOT "IsDeleted" FOR SHARE
            """)
        : db.Database.SqlQuery<string>($"""
            SELECT "AuthorId" AS "Value" FROM "JobPostings" WHERE "Id" = {jobId} AND NOT "IsDeleted" FOR SHARE
            """)).SingleOrDefaultAsync(ct);

    internal static async Task<string?> LockLiveAuthorAsync(ExpertBridgeDbContext db, string profileId, CancellationToken ct,
        bool requirePublicAuthor) =>
        await db.Database.SqlQuery<string>($"""
            SELECT u."Id" AS "Value" FROM "Profiles" p JOIN "Users" u ON u."Id" = p."UserId"
            WHERE p."Id" = {profileId} AND NOT p."IsDeleted" AND NOT u."IsDeleted"
                AND (NOT {requirePublicAuthor} OR (NOT p."IsBanned" AND NOT u."IsBanned")) FOR SHARE OF p, u
            """).SingleOrDefaultAsync(ct);

    internal static async Task<bool> HasLiveAncestryAsync(ExpertBridgeDbContext db, string targetId, CommentState target,
        CancellationToken ct, bool requirePublicAuthor)
    {
        if ((target.PostId is null) == (target.JobPostingId is null))
        {
            return false;
        }
        // Take row locks that conflict with any UPDATE or DELETE, not just key changes. Read committed will
        // recheck a row if its update commits while we wait; once read, these facts remain stable until COMMIT.
        var threadAuthor = await LockLiveThreadAsync(db, target.PostId, target.JobPostingId, ct);
        var lockedAuthors = new HashSet<string>(StringComparer.Ordinal) { target.AuthorId };
        if (threadAuthor is null || (lockedAuthors.Add(threadAuthor) &&
            await LockLiveAuthorAsync(db, threadAuthor, ct, requirePublicAuthor) is null))
        {
            return false;
        }
        var visited = new HashSet<string>(StringComparer.Ordinal) { targetId };
        var parentId = target.ParentCommentId;
        while (parentId is not null)
        {
            if (!visited.Add(parentId))
            {
                return false;
            }
            var parent = await db.Database.SqlQuery<CommentState>($"""
                SELECT "AuthorId", "PostId", "JobPostingId", "ParentCommentId"
                FROM "Comments" WHERE "Id" = {parentId} AND NOT "IsDeleted" FOR SHARE
                """).SingleOrDefaultAsync(ct);
            if (parent is null || parent.PostId != target.PostId || parent.JobPostingId != target.JobPostingId ||
                (lockedAuthors.Add(parent.AuthorId) && await LockLiveAuthorAsync(db, parent.AuthorId, ct, requirePublicAuthor) is null))
            {
                return false;
            }
            parentId = parent.ParentCommentId;
        }
        return true;
    }

    /// <summary>Identifiers needed to validate a comment graph; contains no private content.</summary>
    public sealed record CommentState(string AuthorId, string? PostId, string? JobPostingId, string? ParentCommentId);

    // Set ExecutionStrategy.Current for the configured Npgsql retrying strategy, without replaying this write.
    private sealed class SingleAttemptStrategy(ExpertBridgeDbContext db)
        : ExecutionStrategy(db, 0, TimeSpan.Zero)
    {
        protected override bool ShouldRetryOn(Exception exception) => false;
    }
}

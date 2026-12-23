// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Linq.Expressions;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Comments;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Contract.Queries;

/// <summary>
///     Provides extension methods for querying and projecting Comment entities.
/// </summary>
/// <remarks>
///     These query extensions enable reusable patterns for loading related data including nested replies
///     and projecting to response DTOs with user-specific vote states.
/// </remarks>
public static class CommentQueries
{
    /// <summary>
    ///     Eagerly loads all related data for top-level comments including author, votes, media, and nested replies.
    /// </summary>
    /// <param name="query">The source queryable of comments.</param>
    /// <returns>A queryable of top-level comments with all navigation properties included.</returns>
    /// <remarks>
    ///     Filters to only top-level comments (ParentCommentId == null).
    ///     Uses AsNoTracking for read-only queries. Includes: Votes, Author, Medias, Replies with Authors.
    /// </remarks>
    public static IQueryable<Comment> FullyPopulatedCommentQuery(this IQueryable<Comment> query)
    {
        return query
            .Where(c => c.ParentCommentId == null)
            .IncludeFullComment();
    }

    /// <summary>
    ///     Eagerly loads all related data for the single comment with the given ID, whether it is a top-level
    ///     comment or a reply.
    /// </summary>
    /// <param name="query">The source queryable of comments.</param>
    /// <param name="commentId">The ID of the comment to load.</param>
    /// <returns>A queryable containing at most the requested comment, with all navigation properties included.</returns>
    /// <remarks>
    ///     Unlike <see cref="FullyPopulatedCommentQuery(IQueryable{Comment}, Expression{Func{Comment, bool}})" />,
    ///     this does not restrict the result to top-level comments, so it can load replies by ID (for example to
    ///     return a reply after it has been edited or voted on).
    /// </remarks>
    public static IQueryable<Comment> FullyPopulatedCommentByIdQuery(
        this IQueryable<Comment> query,
        string commentId)
    {
        return query
            .Where(c => c.Id == commentId)
            .IncludeFullComment();
    }

    private static IQueryable<Comment> IncludeFullComment(this IQueryable<Comment> query)
    {
        return query
            .AsNoTracking()
            .AsSplitQuery()
            .Include(c => c.Votes)
            .Include(c => c.Author)
            .Include(c => c.Medias)
            .Include(c => c.Replies)
            .ThenInclude(r => r.Author);
    }

    /// <summary>
    ///     Eagerly loads all related data for comments and filters by the specified predicate.
    /// </summary>
    /// <param name="query">The source queryable of comments.</param>
    /// <param name="predicate">The filter expression to apply.</param>
    /// <returns>A filtered queryable with all navigation properties included.</returns>
    public static IQueryable<Comment> FullyPopulatedCommentQuery(
        this IQueryable<Comment> query,
        Expression<Func<Comment, bool>> predicate)
    {
        return query
            .FullyPopulatedCommentQuery()
            .Where(predicate);
    }

    /// <summary>
    ///     Projects a queryable of comments to CommentResponse DTOs with user-specific vote information.
    /// </summary>
    /// <param name="query">The source queryable of comments.</param>
    /// <param name="userProfileId">The ID of the current user for determining vote states.</param>
    /// <returns>A queryable of CommentResponse objects with nested replies.</returns>
    public static IQueryable<CommentResponse> SelectCommentResponseFromFullComment(
        this IQueryable<Comment> query,
        string? userProfileId)
    {
        return query
            .Select(c => SelectCommentResponseFromFullComment(c, userProfileId));
    }

    /// <summary>
    ///     Projects a single comment entity to a CommentResponse DTO with user-specific vote information and nested replies.
    /// </summary>
    /// <param name="c">The comment entity to project.</param>
    /// <param name="userProfileId">The ID of the current user for determining vote states.</param>
    /// <returns>A CommentResponse object with calculated vote counts, user vote states, and recursively projected replies.</returns>
    public static CommentResponse SelectCommentResponseFromFullComment(
        this Comment c,
        string? userProfileId)
    {
        return new CommentResponse
        {
            Id = c.Id,
            Content = c.Content,
            Author = c.Author.SelectAuthorResponseFromProfile(),
            AuthorId = c.AuthorId,
            PostId = c.PostId,
            JobPostingId = c.JobPostingId,
            ParentCommentId = c.ParentCommentId,
            LastModified = c.UpdatedAt,
            EditedAt = c.UpdatedAt,
            Upvotes = c.Votes.Count(v => v.IsUpvote),
            Downvotes = c.Votes.Count(v => !v.IsUpvote),
            IsUpvoted = c.Votes.Any(v => v.IsUpvote && v.ProfileId == userProfileId),
            IsDownvoted = c.Votes.Any(v => !v.IsUpvote && v.ProfileId == userProfileId),
            CreatedAt = c.CreatedAt.Value,
            Medias = c.Medias.AsQueryable().SelectMediaObjectResponse().ToList(),
            Replies = c.Replies
                .AsQueryable()
                .OrderBy(c => c.CreatedAt)
                .SelectCommentResponseFromFullComment(userProfileId)
                .ToList()
        };
    }

    /// <summary>
    ///     Projects comments to flat <see cref="CommentResponse" /> rows, leaving
    ///     <see cref="CommentResponse.Replies" /> empty.
    /// </summary>
    /// <param name="query">The source queryable of comments (top-level comments and replies alike).</param>
    /// <param name="userProfileId">
    ///     The profile ID of the current user for determining vote states; <see langword="null" /> or empty for
    ///     anonymous callers.
    /// </param>
    /// <returns>A queryable of flat comment responses; combine with <see cref="BuildCommentTree" /> to nest them.</returns>
    /// <remarks>
    ///     Runs as a single SQL statement. Vote counts and the current user's vote state are computed as SQL
    ///     aggregates, so vote rows are never transferred. Only the author columns needed by
    ///     <see cref="AuthorResponse" /> are selected (the profile's embedding vector is not loaded). Medias are the
    ///     only collection, so joining them cannot cause a cartesian explosion; they are ordered by CreatedAt, then Id.
    ///     The <see cref="CommentResponse" /> objects themselves (including the media URL) are built during
    ///     materialization. Comments whose author is soft-deleted are excluded, matching
    ///     <see cref="FullyPopulatedCommentQuery(IQueryable{Comment})" />.
    /// </remarks>
    public static IQueryable<CommentResponse> SelectFlatCommentResponse(
        this IQueryable<Comment> query,
        string? userProfileId)
    {
        return query
            .AsNoTracking()
            .Where(c => c.Author != null)
            .Select(c => new CommentResponse
            {
                Id = c.Id,
                Content = c.Content,
                Author = new AuthorResponse
                {
                    Id = c.Author.Id,
                    UserId = c.Author.UserId,
                    JobTitle = c.Author.JobTitle,
                    ProfilePictureUrl = c.Author.ProfilePictureUrl,
                    FirstName = c.Author.FirstName,
                    LastName = c.Author.LastName,
                    Username = c.Author.Username
                },
                AuthorId = c.AuthorId,
                PostId = c.PostId,
                JobPostingId = c.JobPostingId,
                ParentCommentId = c.ParentCommentId,
                LastModified = c.UpdatedAt,
                EditedAt = c.UpdatedAt,
                Upvotes = c.Votes.Count(v => v.IsUpvote),
                Downvotes = c.Votes.Count(v => !v.IsUpvote),
                IsUpvoted = c.Votes.Any(v => v.IsUpvote && v.ProfileId == userProfileId),
                IsDownvoted = c.Votes.Any(v => !v.IsUpvote && v.ProfileId == userProfileId),
                CreatedAt = c.CreatedAt.Value,
                Medias = c.Medias
                    .OrderBy(m => m.CreatedAt)
                    .ThenBy(m => m.Id)
                    .Select(m => new MediaObjectResponse
                    {
                        Id = m.Id,
                        Name = m.Name,
                        Type = m.Type,
                        Url = $"https://expert-bridge-media.s3.amazonaws.com/{m.Key}"
                    })
                    .ToList()
            });
    }

    /// <summary>
    ///     Assembles flat comment responses into two-level threads: top-level comments, each carrying every
    ///     descendant reply (at any depth) in <see cref="CommentResponse.Replies" />.
    /// </summary>
    /// <param name="comments">The flat comment responses, e.g. every comment of a single post.</param>
    /// <returns>
    ///     New <see cref="CommentResponse" /> instances for the top-level comments (ParentCommentId == null), ordered
    ///     by CreatedAt then Id. Each one's Replies holds all of its descendants, ordered by CreatedAt then Id, with
    ///     empty Replies of their own. Each reply keeps its real ParentCommentId so clients can still tell which
    ///     comment it answers.
    /// </returns>
    /// <remarks>
    ///     <para>
    ///         Flattening descendants under their top-level comment bounds the JSON nesting depth of the response
    ///         regardless of how deep a thread is, so a long reply chain can never exceed the serializer's maximum
    ///         depth. It also matches the shape the client renders (a comment and one list of replies).
    ///     </para>
    ///     <para>
    ///         The input is not modified. If several inputs share an ID, only the first is used. A comment is omitted
    ///         when its ancestor chain does not reach a top-level comment in <paramref name="comments" />: a missing
    ///         (e.g. soft-deleted) ancestor or a parent cycle. Ancestors are resolved iteratively with memoization, so
    ///         deep threads cannot overflow the stack; overall cost is O(n log n) for the sort plus O(n) for the
    ///         grouping.
    ///     </para>
    /// </remarks>
    public static List<CommentResponse> BuildCommentTree(this IEnumerable<CommentResponse> comments)
    {
        ArgumentNullException.ThrowIfNull(comments);

        var byId = new Dictionary<string, CommentResponse>(StringComparer.Ordinal);
        foreach (var comment in comments)
        {
            byId.TryAdd(comment.Id, comment);
        }

        var rootIdOf = ResolveRootIds(byId);

        var ordered = byId.Values
            .OrderBy(c => c.CreatedAt)
            .ThenBy(c => c.Id, StringComparer.Ordinal)
            .ToList();

        var roots = new List<CommentResponse>();
        var rootsById = new Dictionary<string, CommentResponse>(StringComparer.Ordinal);
        foreach (var comment in ordered.Where(c => c.ParentCommentId is null))
        {
            var root = comment with { Replies = [] };
            roots.Add(root);
            rootsById.Add(root.Id, root);
        }

        foreach (var comment in ordered.Where(c => c.ParentCommentId is not null))
        {
            if (rootIdOf[comment.Id] is { } rootId)
            {
                rootsById[rootId].Replies.Add(comment with { Replies = [] });
            }
        }

        return roots;
    }

    /// <summary>
    ///     Maps every comment ID to the ID of its top-level ancestor, or to <see langword="null" /> when the
    ///     ancestor chain is broken by a missing parent or a cycle.
    /// </summary>
    private static Dictionary<string, string?> ResolveRootIds(Dictionary<string, CommentResponse> byId)
    {
        var rootIdOf = new Dictionary<string, string?>(byId.Count, StringComparer.Ordinal);
        var path = new List<string>();
        var onPath = new HashSet<string>(StringComparer.Ordinal);

        foreach (var start in byId.Values)
        {
            path.Clear();
            onPath.Clear();
            string? rootId;
            var current = start;

            while (true)
            {
                if (rootIdOf.TryGetValue(current.Id, out var known))
                {
                    rootId = known;
                    break;
                }

                if (!onPath.Add(current.Id))
                {
                    rootId = null; // parent cycle
                    break;
                }

                path.Add(current.Id);

                if (current.ParentCommentId is null)
                {
                    rootId = current.Id;
                    break;
                }

                if (!byId.TryGetValue(current.ParentCommentId, out var parent))
                {
                    rootId = null; // missing (e.g. soft-deleted) ancestor
                    break;
                }

                current = parent;
            }

            foreach (var id in path)
            {
                rootIdOf[id] = rootId;
            }
        }

        return rootIdOf;
    }
}

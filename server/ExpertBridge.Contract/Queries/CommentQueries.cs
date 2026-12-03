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
            .AsNoTracking()
            .AsSplitQuery()
            .Where(c => c.ParentCommentId == null)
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
    ///     Projects comments to flat <see cref="CommentResponse" /> rows entirely in SQL, without populating
    ///     <see cref="CommentResponse.Replies" />.
    /// </summary>
    /// <param name="query">The source queryable of comments (top-level comments and replies alike).</param>
    /// <param name="userProfileId">The ID of the current user for determining vote states.</param>
    /// <returns>A queryable of flat comment responses; combine with <see cref="BuildCommentTree" /> to nest them.</returns>
    /// <remarks>
    ///     Vote counts and the current user's vote state are computed as SQL aggregates, so vote rows are never
    ///     transferred. Only the author columns needed by <see cref="AuthorResponse" /> are selected (the profile's
    ///     embedding vector is not loaded), and medias are fetched in a separate split query, so there is no
    ///     cartesian explosion between votes, medias and replies. Comments whose author is soft-deleted are excluded,
    ///     matching the behavior of <see cref="FullyPopulatedCommentQuery(IQueryable{Comment})" />.
    /// </remarks>
    public static IQueryable<CommentResponse> SelectFlatCommentResponse(
        this IQueryable<Comment> query,
        string? userProfileId)
    {
        return query
            .AsNoTracking()
            .AsSplitQuery()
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
                Upvotes = c.Votes.Count(v => v.IsUpvote),
                Downvotes = c.Votes.Count(v => !v.IsUpvote),
                IsUpvoted = c.Votes.Any(v => v.IsUpvote && v.ProfileId == userProfileId),
                IsDownvoted = c.Votes.Any(v => !v.IsUpvote && v.ProfileId == userProfileId),
                CreatedAt = c.CreatedAt.Value,
                Medias = c.Medias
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
    ///     Assembles flat comment responses (top-level comments and replies at any depth) into nested trees.
    /// </summary>
    /// <param name="comments">The flat comment responses, e.g. every comment of a single post.</param>
    /// <returns>
    ///     The top-level comments (ParentCommentId == null) ordered by CreatedAt, each with its replies nested at
    ///     every depth and ordered by CreatedAt.
    /// </returns>
    /// <remarks>
    ///     Runs in O(n) without recursion, so arbitrarily deep threads cannot overflow the stack. Replies whose
    ///     parent is not in <paramref name="comments" /> (e.g. a soft-deleted parent) are unreachable from a
    ///     top-level comment and are therefore omitted, as are any comments caught in a parent cycle.
    /// </remarks>
    public static List<CommentResponse> BuildCommentTree(this IEnumerable<CommentResponse> comments)
    {
        ArgumentNullException.ThrowIfNull(comments);

        var ordered = comments
            .OrderBy(c => c.CreatedAt)
            .ThenBy(c => c.Id, StringComparer.Ordinal)
            .ToList();

        var byId = new Dictionary<string, CommentResponse>(ordered.Count, StringComparer.Ordinal);
        foreach (var comment in ordered)
        {
            comment.Replies = [];
            byId.TryAdd(comment.Id, comment);
        }

        var roots = new List<CommentResponse>();
        foreach (var comment in ordered)
        {
            if (comment.ParentCommentId is null)
            {
                roots.Add(comment);
            }
            else if (byId.TryGetValue(comment.ParentCommentId, out var parent))
            {
                parent.Replies.Add(comment);
            }
        }

        return roots;
    }
}

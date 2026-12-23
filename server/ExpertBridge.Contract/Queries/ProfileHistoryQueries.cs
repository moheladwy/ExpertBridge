using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.Posts;
using Microsoft.EntityFrameworkCore;
using Pgvector;
using Pgvector.EntityFrameworkCore;

namespace ExpertBridge.Contract.Queries;

/// <summary>SQL projections for bounded profile history; no entity graphs, embeddings or vote rows are loaded.</summary>
public static class ProfileHistoryQueries
{
    /// <summary>Projects posts using SQL vote aggregates and a count of effectively public comments.</summary>
    public static IQueryable<PostResponse> SelectPublicPostResponse(
        this IQueryable<Post> query, string? viewerId, IQueryable<Comment> visibleComments, Vector? rankingEmbedding = null)
    {
        return query.AsNoTracking().Select(p => new PostResponse
        {
            Id = p.Id,
            Title = p.Title,
            Content = p.Content,
            Language = p.Language,
            CreatedAt = p.CreatedAt,
            LastModified = p.UpdatedAt,
            EditedAt = p.UpdatedAt,
            Author = new AuthorResponse
            {
                Id = p.Author.Id,
                UserId = p.Author.UserId,
                JobTitle = p.Author.JobTitle,
                ProfilePictureUrl = p.Author.ProfilePictureUrl,
                FirstName = p.Author.FirstName,
                LastName = p.Author.LastName,
                Username = p.Author.Username
            },
            Upvotes = p.Votes.Count(v => v.IsUpvote),
            Downvotes = p.Votes.Count(v => !v.IsUpvote),
            IsUpvoted = p.Votes.Any(v => v.IsUpvote && v.ProfileId == viewerId),
            IsDownvoted = p.Votes.Any(v => !v.IsUpvote && v.ProfileId == viewerId),
            Comments = visibleComments.Count(c => c.PostId == p.Id),
            RelevanceScore = rankingEmbedding == null ? null : p.Embedding.CosineDistance(rankingEmbedding),
            Tags = p.PostTags.OrderBy(pt => pt.TagId).Select(pt => new TagResponse
            {
                TagId = pt.Tag.Id,
                EnglishName = pt.Tag.EnglishName,
                ArabicName = pt.Tag.ArabicName,
                Description = pt.Tag.Description
            }).ToList(),
            Medias = p.Medias.OrderBy(m => m.CreatedAt).ThenBy(m => m.Id).Select(m => new MediaObjectResponse
            {
                Id = m.Id,
                Name = m.Name,
                Type = m.Type,
                Url = $"https://expert-bridge-media.s3.amazonaws.com/{m.Key}"
            }).ToList()
        });
    }

    /// <summary>Projects visible top-level comments to flat history items without loading descendants.</summary>
    /// <remarks>Call after applying effective visibility, author/top-level filtering and Skip/Take.</remarks>
    public static IQueryable<ProfileCommentResponse> SelectProfileCommentResponse(this IQueryable<Comment> query, string? viewerId)
    {
        return query.AsNoTracking().Select(c => new ProfileCommentResponse
        {
            Id = c.Id,
            Content = c.Content,
            AuthorId = c.AuthorId,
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
            PostId = c.PostId,
            PostTitle = c.Post != null && c.Post.Author != null ? c.Post.Title : null,
            JobPostingId = c.JobPostingId,
            ParentCommentId = c.ParentCommentId,
            CreatedAt = c.CreatedAt.Value,
            LastModified = c.UpdatedAt,
            Upvotes = c.Votes.Count(v => v.IsUpvote),
            Downvotes = c.Votes.Count(v => !v.IsUpvote),
            IsUpvoted = c.Votes.Any(v => v.IsUpvote && v.ProfileId == viewerId),
            IsDownvoted = c.Votes.Any(v => !v.IsUpvote && v.ProfileId == viewerId),
            Medias = c.Medias.OrderBy(m => m.CreatedAt).ThenBy(m => m.Id).Select(m => new MediaObjectResponse
            {
                Id = m.Id,
                Name = m.Name,
                Type = m.Type,
                Url = $"https://expert-bridge-media.s3.amazonaws.com/{m.Key}"
            }).ToList()
        });
    }
}

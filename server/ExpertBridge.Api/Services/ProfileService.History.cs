using System.ComponentModel.DataAnnotations;
using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Requests.ProfileHistory;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Exceptions;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Api.Services;

public sealed partial class ProfileService
{
    /// <summary>Gets a bounded page of the profile's nondeleted posts from the requesting voter's perspective.</summary>
    public async Task<PagedResponse<PostResponse>> GetPostsPageAsync(
        string profileId, string? viewerId, ProfileHistoryRequest request, CancellationToken cancellationToken = default)
    {
        var offset = GetHistoryOffset(request);
        if (!await _dbContext.Profiles.AnyAsync(p => p.Id == profileId, cancellationToken))
        {
            throw new ProfileNotFoundException($"Profile with id={profileId} was not found for retrieving posts.");
        }

        // The author predicate matches the required author join in the existing unpaged route.
        var query = _dbContext.Posts.AsNoTracking().Where(p => p.AuthorId == profileId && p.Author != null);
        var total = await query.CountAsync(cancellationToken);
        var ascending = request.Order == "asc";
        var ordered = request.SortBy switch
        {
            "updatedAt" => ascending ? query.OrderBy(p => p.UpdatedAt) : query.OrderByDescending(p => p.UpdatedAt),
            "popularity" => ascending
                ? query.OrderBy(p => p.Votes.Count(v => v.IsUpvote) - p.Votes.Count(v => !v.IsUpvote))
                : query.OrderByDescending(p => p.Votes.Count(v => v.IsUpvote) - p.Votes.Count(v => !v.IsUpvote)),
            _ => ascending ? query.OrderBy(p => p.CreatedAt) : query.OrderByDescending(p => p.CreatedAt)
        };
        var data = await ordered.ThenBy(p => p.Id).Skip(offset).Take(request.PageSize)
            .SelectProfilePostResponse(viewerId).ToListAsync(cancellationToken);
        return new PagedResponse<PostResponse>(data, new PaginationResponse(request.Page, request.PageSize, total));
    }

    /// <summary>Gets flat, top-level comment history on posts and jobs, preserving the unpaged history's visibility.</summary>
    public async Task<PagedResponse<ProfileCommentResponse>> GetCommentsPageAsync(
        string profileId, string? viewerId, ProfileHistoryRequest request, CancellationToken cancellationToken = default)
    {
        var offset = GetHistoryOffset(request);
        if (!await _dbContext.Profiles.AnyAsync(p => p.Id == profileId, cancellationToken))
        {
            // Preserve the existing comment-history exception semantics.
            throw new UserNotFoundException($"Profile with id={profileId} was not found for retrieving comments.");
        }

        var query = _dbContext.Comments.AsNoTracking()
            .Where(c => c.AuthorId == profileId && c.ParentCommentId == null && c.Author != null);
        var total = await query.CountAsync(cancellationToken);
        var ascending = request.Order == "asc";
        var ordered = request.SortBy switch
        {
            "updatedAt" => ascending ? query.OrderBy(c => c.UpdatedAt) : query.OrderByDescending(c => c.UpdatedAt),
            "popularity" => ascending
                ? query.OrderBy(c => c.Votes.Count(v => v.IsUpvote) - c.Votes.Count(v => !v.IsUpvote))
                : query.OrderByDescending(c => c.Votes.Count(v => v.IsUpvote) - c.Votes.Count(v => !v.IsUpvote)),
            _ => ascending ? query.OrderBy(c => c.CreatedAt) : query.OrderByDescending(c => c.CreatedAt)
        };
        var data = await ordered.ThenBy(c => c.Id).Skip(offset).Take(request.PageSize)
            .SelectProfileCommentResponse(viewerId).ToListAsync(cancellationToken);
        return new PagedResponse<ProfileCommentResponse>(data, new PaginationResponse(request.Page, request.PageSize, total));
    }

    private static int GetHistoryOffset(ProfileHistoryRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var errors = new List<ValidationResult>();
        if (!Validator.TryValidateObject(request, new ValidationContext(request), errors, validateAllProperties: true))
        {
            throw new global::ExpertBridge.Core.Exceptions.BadHttpRequestException(string.Join(" ", errors.Select(e => e.ErrorMessage)));
        }

        return checked((request.Page - 1) * request.PageSize);
    }
}

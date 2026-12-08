using System.Security.Claims;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Services;

/// <summary>Reads user profile PII for the dashboard only after a fresh operator-grant check.</summary>
internal sealed class AdminUserProfiles(AdminModerationAccess access, IDbContextFactory<ExpertBridgeDbContext> factory)
{
    /// <returns>The active profiles, newest first, or <see langword="null"/> when the caller is no longer authorized.</returns>
    internal async Task<List<ProfileResponse>?> ReadAsync(ClaimsPrincipal caller, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        if (await access.GetAuthorizedIdAsync(caller, ct) is null) return null;

        await using var db = await factory.CreateDbContextAsync(ct);
        return await db.Profiles
            .AsNoTracking()
            .Where(p => !p.IsDeleted)
            .OrderByDescending(p => p.CreatedAt)
            .Select(p => new ProfileResponse
            {
                Id = p.Id,
                UserId = p.UserId,
                CreatedAt = p.CreatedAt!.Value,
                Email = p.Email,
                FirstName = p.FirstName,
                LastName = p.LastName,
                IsBanned = p.IsBanned,
                JobTitle = p.JobTitle,
                Bio = p.Bio,
                PhoneNumber = p.PhoneNumber,
                ProfilePictureUrl = p.ProfilePictureUrl,
                Rating = p.Rating,
                RatingCount = p.RatingCount,
                Username = p.Username,
                IsOnboarded = p.User.IsOnboarded,
                Skills = p.ProfileSkills.Select(ps => ps.Skill.Name).ToList(),
                CommentsUpvotes = p.Comments.Sum(c => c.Votes.Count(v => v.IsUpvote)),
                CommentsDownvotes = p.Comments.Sum(c => c.Votes.Count(v => !v.IsUpvote)),
                Reputation = p.Comments.Sum(c => c.Votes.Count(v => v.IsUpvote)) -
                             p.Comments.Sum(c => c.Votes.Count(v => !v.IsUpvote))
            })
            .ToListAsync(ct);
    }
}

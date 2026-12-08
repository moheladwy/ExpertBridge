using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Services;

/// <summary>The ordinary Admin Posts list: effectively public posts, filtered, counted and paged in PostgreSQL.</summary>
internal static class AdminPublicPosts
{
    internal const int MaximumPageSize = 50;

    internal static async Task<AdminPostPage> ReadPageAsync(ExpertBridgeDbContext db, string? search, int skip, int take,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(db);
        skip = Math.Max(0, skip);
        take = Math.Clamp(take, 1, MaximumPageSize);
        var query = db.PublicPosts();
        if (!string.IsNullOrWhiteSpace(search))
        {
            // Escape LIKE metacharacters so the search term is matched literally.
            var pattern = $"%{search.Trim().Replace(@"\", @"\\", StringComparison.Ordinal)
                .Replace("%", @"\%", StringComparison.Ordinal).Replace("_", @"\_", StringComparison.Ordinal)}%";
            query = query.Where(p => EF.Functions.ILike(p.Id, pattern, @"\") ||
                EF.Functions.ILike(p.Title, pattern, @"\") || EF.Functions.ILike(p.Content, pattern, @"\") ||
                EF.Functions.ILike(p.Author.Username, pattern, @"\") ||
                EF.Functions.ILike(p.Author.FirstName, pattern, @"\") ||
                EF.Functions.ILike(p.Author.LastName, pattern, @"\") ||
                p.PostTags.Any(t => EF.Functions.ILike(t.Tag.EnglishName, pattern, @"\") ||
                    EF.Functions.ILike(t.Tag.ArabicName!, pattern, @"\")));
        }

        var total = await query.CountAsync(ct);
        // The shared projection is evaluated client-side over the included graph, so include it for this page only.
        var items = await query.OrderByDescending(p => p.CreatedAt).ThenBy(p => p.Id).Skip(skip).Take(take)
            .FullyPopulatedPostQuery().AsSplitQuery().SelectPostResponseFromFullPost(null).ToListAsync(ct);
        return new AdminPostPage(items, total);
    }
}

internal sealed record AdminPostPage(List<PostResponse> Items, int Total);

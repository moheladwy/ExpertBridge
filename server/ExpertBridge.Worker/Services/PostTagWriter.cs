using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.ManyToManyRelationships.PostTags;
using ExpertBridge.Core.Entities.Tags;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Worker.Services;

/// <summary>
///     Persists a validated categorization for a regular Post inside the caller's transaction, after the caller has
///     locked the post and verified that this exact revision may still be written.
/// </summary>
internal static class PostTagWriter
{
    /// <summary>
    ///     Links the tags to the post and idempotently adds them to the author's interests. The caller publishes
    ///     <c>UserInterestsUpdatedMessage</c> for <paramref name="authorProfileId" /> after its transaction commits.
    /// </summary>
    public static async Task SaveAsync(ExpertBridgeDbContext db, string postId, string authorProfileId,
        PostCategorizerResponse result, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(result.Language) || result.Language.Length > 20 || result.Tags is not { Count: <= 50 } ||
            result.Tags.Any(t => t is null || string.IsNullOrWhiteSpace(t.EnglishName) ||
                t.EnglishName.Length > TagEntityConstraints.MaxNameLength ||
                string.IsNullOrWhiteSpace(t.ArabicName) || t.ArabicName.Length > TagEntityConstraints.MaxNameLength ||
                string.IsNullOrWhiteSpace(t.Description) || t.Description.Length > TagEntityConstraints.MaxDescriptionLength))
        {
            throw new RemoteServiceCallFailedException("Invalid post categorization response.");
        }

        var english = result.Tags.Select(t => t.EnglishName).ToArray();
        var arabic = result.Tags.Select(t => t.ArabicName).ToArray();
        var known = await db.Tags.Where(t => english.Contains(t.EnglishName) || arabic.Contains(t.ArabicName))
            .ToListAsync(ct);
        var linked = (await db.PostTags.Where(t => t.PostId == postId).Select(t => t.TagId).ToArrayAsync(ct)).ToHashSet();
        var tagIds = new HashSet<string>(StringComparer.Ordinal);
        foreach (var raw in result.Tags.OrderBy(t => t.EnglishName, StringComparer.Ordinal))
        {
            var tag = known.Find(t => t.EnglishName == raw.EnglishName) ?? known.Find(t => t.ArabicName == raw.ArabicName);
            if (tag is null)
            {
                tag = new Tag { EnglishName = raw.EnglishName, ArabicName = raw.ArabicName, Description = raw.Description };
                db.Tags.Add(tag);
                known.Add(tag);
            }
            tagIds.Add(tag.Id);
            if (linked.Add(tag.Id)) db.PostTags.Add(new PostTag { PostId = postId, TagId = tag.Id });
        }
        await db.SaveChangesAsync(ct);

        // Same effect as the legacy TaggingService: the author's interests grow with their own post's tags.
        // ON CONFLICT keeps retries and concurrent vote/comment interest writes harmless.
        var ids = tagIds.ToArray();
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO "UserInterests" ("ProfileId", "TagId")
            SELECT {authorProfileId}, tag_id FROM unnest({ids}) AS tag_id
            ON CONFLICT DO NOTHING
            """, ct);
    }
}

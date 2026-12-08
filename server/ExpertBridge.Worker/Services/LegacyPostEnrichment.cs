using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Pgvector;

namespace ExpertBridge.Worker.Services;

/// <summary>Startup decision: whether the audited Post enrichment outbox owns regular Post tags and embeddings.</summary>
public sealed class AuditedPostEnrichmentMode(bool isEnabled)
{
    public const string Section = "AuditedPostEnrichment";

    public bool IsEnabled { get; } = isEnabled;

    /// <summary>All three deployment attestations are required; any missing flag keeps the legacy route.</summary>
    public static AuditedPostEnrichmentMode FromConfiguration(IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(configuration);
        return new(configuration.GetValue<bool>($"{Section}:Enabled") &&
            configuration.GetValue<bool>($"{Section}:ContentSchemaVerified") &&
            configuration.GetValue<bool>($"{Section}:LegacyWorkersQuiesced"));
    }
}

/// <summary>
///     Regular Post tags and embeddings through the legacy broker routes while audited enrichment is off (the default).
///     Broker payloads carry only the Post ID. The model input is the current revision read from the database, and the
///     result is written only if that exact revision is still public, unhidden and missing the effect.
/// </summary>
public sealed class LegacyPostEnrichment(IDbContextFactory<ExpertBridgeDbContext> contexts, IPostTagModel tagger,
    IEmbeddingService embeddings, IPublishEndpoint publisher, AuditedAiModerationReadiness readiness,
    AuditedPostEnrichmentMode mode, TimeProvider clock, ILogger<LegacyPostEnrichment> logger)
{
    private static readonly TimeSpan ModelTimeout = TimeSpan.FromSeconds(60);

    /// <summary>Generates and writes tags (and the author's interests) for the current revision.</summary>
    /// <returns>True only if this call committed the tags.</returns>
    public async Task<bool> TagAsync(string postId, CancellationToken ct)
    {
        var input = await ReadAsync(postId, tags: true, ct);
        if (input is null) return false;
        var result = await tagger.GenerateTagsAsync(input.Title, input.Body).WaitAsync(ModelTimeout, clock, ct) ??
            throw new RemoteServiceCallFailedException("No post tags returned.");
        var author = await CommitAsync(input, new(result, null), ct);
        if (author is null) return false;
        // After commit only. Duplicates are harmless: the consumer recomputes the profile's interest embedding.
        await publisher.Publish(new UserInterestsUpdatedMessage { UserProfileId = author }, ct);
        return true;
    }

    /// <summary>Generates and writes the embedding for the current revision.</summary>
    /// <returns>True only if this call committed the embedding.</returns>
    public async Task<bool> EmbedAsync(string postId, CancellationToken ct)
    {
        var input = await ReadAsync(postId, tags: false, ct);
        if (input is null) return false;
        var vector = await embeddings.GenerateEmbedding($"{input.Title} {input.Body}").WaitAsync(ModelTimeout, clock, ct) ??
            throw new RemoteServiceCallFailedException("No post embedding returned.");
        return await CommitAsync(input, new(null, vector), ct) is not null;
    }

    /// <summary>
    ///     Posts the legacy route may enrich: public (live, unbanned author), not hidden, and — only while audited AI
    ///     moderation is on — already reviewed. A visible reviewed revision is either clean or restored by an admin.
    /// </summary>
    public static IQueryable<Post> Eligible(ExpertBridgeDbContext db, bool moderationRequired) =>
        (db ?? throw new ArgumentNullException(nameof(db))).PublicPosts().Where(p => p.CurrentDeletionEventId == null && (!moderationRequired || p.IsProcessed));

    /// <summary>Publishes ID-only legacy requests for eligible posts missing an effect (periodic retry).</summary>
    public static async Task RequeueMissingAsync(ExpertBridgeDbContext db, IPublishEndpoint publisher,
        bool moderationRequired, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(publisher);
        var missing = await Eligible(db, moderationRequired).Where(p => !p.IsTagged || p.Embedding == null)
            .Select(p => new { p.Id, p.IsTagged, IsEmbedded = p.Embedding != null }).ToListAsync(ct);
        foreach (var post in missing)
        {
            if (!post.IsTagged) await publisher.Publish(new TagPostMessage { PostId = post.Id, IsJobPosting = false }, ct);
            if (!post.IsEmbedded) await publisher.Publish(new EmbedPostMessage { PostId = post.Id, IsJobPosting = false }, ct);
        }
    }

    private bool ModerationRequired => readiness.Actor is not null;

    private async Task<Input?> ReadAsync(string postId, bool tags, CancellationToken ct)
    {
        if (mode.IsEnabled) return null; // The audited outbox owns regular Posts; never write from a legacy payload.
        await using var db = await contexts.CreateDbContextAsync(ct);
        return await Missing(Eligible(db, ModerationRequired), tags).Where(p => p.Id == postId)
            .Select(p => new Input(p.Id, p.ModerationGeneration, tags, p.Title, p.Content)).SingleOrDefaultAsync(ct);
    }

    private static IQueryable<Post> Missing(IQueryable<Post> posts, bool tags) =>
        tags ? posts.Where(p => !p.IsTagged) : posts.Where(p => p.Embedding == null);

    /// <returns>The author profile ID if the effect was written, otherwise null.</returns>
    private async Task<string?> CommitAsync(Input input, ModelResult result, CancellationToken ct)
    {
        await using var strategyDb = await contexts.CreateDbContextAsync(ct);
        return await strategyDb.Database.CreateExecutionStrategy().ExecuteAsync(async token =>
        {
            await using var db = await contexts.CreateDbContextAsync(token);
            await using var transaction = await db.Database.BeginTransactionAsync(token);
            // Same order as moderation transitions: lock the target, then its current author, then re-check.
            var author = await db.Database.SqlQuery<string>($"""
                SELECT "AuthorId" AS "Value" FROM "Posts" WHERE "Id" = {input.PostId} AND NOT "IsDeleted" FOR UPDATE
                """).SingleOrDefaultAsync(token);
            var liveAuthor = author is not null && await db.Database.SqlQuery<string>($"""
                SELECT p."Id" AS "Value" FROM "Profiles" p JOIN "Users" u ON p."UserId" = u."Id"
                WHERE p."Id" = {author} AND NOT p."IsDeleted" AND NOT u."IsDeleted"
                    AND NOT p."IsBanned" AND NOT u."IsBanned" FOR SHARE OF p, u
                """).SingleOrDefaultAsync(token) is not null;
            if (!liveAuthor) return null;

            // The exact read revision, still public, unhidden and missing this effect; edits/hides fence us out.
            var target = Missing(Eligible(db, ModerationRequired), input.Tags)
                .Where(p => p.Id == input.PostId && p.ModerationGeneration == input.Generation);
            var tags = result.Tags;
            var updated = tags is not null
                ? await target.ExecuteUpdateAsync(set => set.SetProperty(p => p.Language, tags.Language)
                    .SetProperty(p => p.IsTagged, true), token)
                : await target.ExecuteUpdateAsync(set => set.SetProperty(p => p.Embedding, result.Embedding), token);
            if (updated != 1)
            {
                if (logger.IsEnabled(LogLevel.Information))
                {
                    logger.LogInformation("Legacy Post enrichment {PostId}/{Generation} skipped: revision no longer eligible",
                        input.PostId, input.Generation);
                }
                return null;
            }
            if (tags is not null)
            {
                await PostTagWriter.SaveAsync(db, input.PostId, author!, tags, token);
            }
            await transaction.CommitAsync(token);
            return author;
        }, ct);
    }

    private sealed record Input(string PostId, long Generation, bool Tags, string Title, string Body);
    private sealed record ModelResult(PostCategorizerResponse? Tags, Vector? Embedding);
}

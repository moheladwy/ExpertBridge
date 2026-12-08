using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.ManyToManyRelationships.PostTags;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Tags;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Pgvector;

namespace ExpertBridge.Worker.Services;

internal interface IAuditedPostTagger
{
    Task<PostCategorizerResponse?> GenerateTagsAsync(string title, string body);
}

/// <summary>Delivers the audited Post outbox directly to the models. The legacy broker routes are JobPosting-only.</summary>
internal sealed class AuditedPostEnrichmentDispatcher(IDbContextFactory<ExpertBridgeDbContext> contexts,
    IAuditedPostTagger tagger, IEmbeddingService embeddings, TimeProvider clock,
    ILogger<AuditedPostEnrichmentDispatcher> logger)
{
    private static readonly TimeSpan LeaseDuration = TimeSpan.FromMinutes(2);
    private static readonly TimeSpan ModelTimeout = TimeSpan.FromSeconds(60);
    private const int BatchSize = 10;

    public async Task<int> DispatchPendingAsync(CancellationToken ct)
    {
        var claimed = 0;
        for (; claimed < BatchSize; claimed++)
        {
            var claim = await ClaimAsync(ct);
            if (claim is null) break;

            try
            {
                await ProcessAsync(claim, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !ct.IsCancellationRequested)
            {
                // Leave the lease to expire. One unavailable model must not hold up the other effect.
                // Provider and persistence exceptions can embed input/output; log metadata only.
                logger.LogWarning("Post enrichment {PostId}/{Generation}/{Kind} remains retryable ({ErrorType})",
                    claim.PostId, claim.Generation, claim.Kind, ex.GetType().Name);
            }
        }
        return claimed;
    }

    private async Task<Claim?> ClaimAsync(CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        var now = clock.GetUtcNow().UtcDateTime;
        var leaseToken = Guid.NewGuid();
        // Single short statement: even an ambiguous acknowledgment leaves a timed lease, not lost work.
        var claims = await db.Database.SqlQuery<Claim>($"""
            WITH next AS (
                SELECT "PostId", "Generation", "Kind" FROM "PostEnrichmentWork"
                WHERE "CompletedAt" IS NULL AND "AvailableAt" <= {now}
                ORDER BY "AvailableAt", "PostId", "Generation", "Kind"
                LIMIT 1 FOR UPDATE SKIP LOCKED
            )
            UPDATE "PostEnrichmentWork" w SET "LeaseToken" = {leaseToken}, "AvailableAt" = {now.Add(LeaseDuration)}
            FROM next n WHERE (w."PostId", w."Generation", w."Kind") = (n."PostId", n."Generation", n."Kind")
            RETURNING w."PostId", w."Generation", w."Kind", w."LeaseToken", w."AvailableAt"
            """).ToListAsync(ct);
        return claims.SingleOrDefault();
    }

    private async Task ProcessAsync(Claim claim, CancellationToken ct)
    {
        Input? input;
        await using (var db = await contexts.CreateDbContextAsync(ct))
        {
            input = await EligiblePost(db, claim, clock.GetUtcNow().UtcDateTime)
                .Select(p => new Input(p.Title, p.Content)).SingleOrDefaultAsync(ct);
        }
        if (input is null)
        {
            // Stale generations, hidden targets or already materialized effects are terminal, but a lease that
            // expired before the input read is not proof of ineligibility. Only a live lease may settle this skip.
            await using var db = await contexts.CreateDbContextAsync(ct);
            var now = clock.GetUtcNow().UtcDateTime;
            await AcknowledgeAsync(CurrentLease(db, claim).Where(w => w.AvailableAt > now), ct);
            return;
        }

        ct.ThrowIfCancellationRequested();
        if (claim.AvailableAt <= clock.GetUtcNow().UtcDateTime) return;
        // No DB transaction/locks are held across model work. Only this verified snapshot leaves the worker.
        var result = claim.Kind switch
        {
            PostEnrichmentKind.Tags => new ModelResult(await tagger.GenerateTagsAsync(input.Title, input.Body)
                .WaitAsync(ModelTimeout, clock, ct) ?? throw new RemoteServiceCallFailedException("No post tags returned."), null),
            PostEnrichmentKind.Embedding => new ModelResult(null, await embeddings.GenerateEmbedding($"{input.Title} {input.Body}")
                .WaitAsync(ModelTimeout, clock, ct) ?? throw new RemoteServiceCallFailedException("No post embedding returned.")),
            _ => throw new InvalidOperationException("Unknown Post enrichment kind.")
        };

        await using var strategyDb = await contexts.CreateDbContextAsync(ct);
        await strategyDb.Database.CreateExecutionStrategy().ExecuteAsync(
            token => CommitAsync(claim, result, token), ct);
    }

    private async Task CommitAsync(Claim claim, ModelResult result, CancellationToken ct)
    {
        await using var db = await contexts.CreateDbContextAsync(ct);
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        // Same order as moderation transitions: lock the target, then current author, before touching the outbox.
        var profile = await db.Database.SqlQuery<string>($"""
            SELECT "AuthorId" AS "Value" FROM "Posts" WHERE "Id" = {claim.PostId} FOR UPDATE
            """).SingleOrDefaultAsync(ct);
        var liveAuthor = profile is not null && await db.Database.SqlQuery<string>($"""
            SELECT p."Id" AS "Value" FROM "Profiles" p JOIN "Users" u ON p."UserId" = u."Id"
            WHERE p."Id" = {profile} AND NOT p."IsDeleted" AND NOT u."IsDeleted"
                AND NOT p."IsBanned" AND NOT u."IsBanned" FOR SHARE OF p, u
            """).SingleOrDefaultAsync(ct) is not null;

        // Keep the claim locked while writing. A replacement lease, timeout or committed prior attempt fences us out.
        var now = clock.GetUtcNow().UtcDateTime;
        var lease = await db.Database.SqlQuery<Guid>($"""
            SELECT "LeaseToken" AS "Value" FROM "PostEnrichmentWork"
            WHERE "PostId" = {claim.PostId} AND "Generation" = {claim.Generation} AND "Kind" = {(int)claim.Kind}
                AND "LeaseToken" = {claim.LeaseToken} AND "CompletedAt" IS NULL AND "AvailableAt" > {now}
            FOR UPDATE
            """).SingleOrDefaultAsync(ct);
        if (lease != claim.LeaseToken) return;

        var eligible = EligiblePost(db, claim, now);
        if (liveAuthor)
        {
            var tags = result.Tags;
            var updated = tags is not null
                ? await eligible.ExecuteUpdateAsync(set => set.SetProperty(p => p.Language, tags.Language)
                    .SetProperty(p => p.IsTagged, true), ct)
                : await eligible.ExecuteUpdateAsync(set => set.SetProperty(p => p.Embedding, result.Embedding), ct);

            if (updated == 1 && tags is not null)
            {
                await SavePostTagsAsync(db, claim.PostId, tags, ct);
            }
        }
        await AcknowledgeAsync(CurrentLease(db, claim), ct);
        await transaction.CommitAsync(ct);
    }

    private static IQueryable<Post> EligiblePost(ExpertBridgeDbContext db, Claim claim, DateTime now)
    {
        var work = CurrentLease(db, claim).Where(w => w.AvailableAt > now);
        return db.PublicPosts().Where(p => p.Id == claim.PostId && p.ModerationGeneration == claim.Generation &&
            p.CurrentDeletionEventId == null && p.IsProcessed &&
            (claim.Kind == PostEnrichmentKind.Tags ? !p.IsTagged : p.Embedding == null) &&
            work.Any(w => (w.RestoreEventId == null && p.IsSafeContent && db.AiModerationDecisions.Any(d =>
                d.TargetKind == ContentDeletionTargetKind.Post && d.TargetId == p.Id && d.Generation == w.Generation &&
                d.CleanFollowUpPending && d.DeletionEventId == null)) ||
                (w.RestoreEventId != null && (from audit in db.ContentDeletionAuditEvents
                    join intent in db.ModerationTransitionIntents on audit.Id equals intent.AuditEventId
                    where audit.Id == w.RestoreEventId && audit.Action == ContentDeletionAction.Restore &&
                        audit.ActorType == ContentDeletionActorType.Admin && audit.TargetKind == ContentDeletionTargetKind.Post &&
                        audit.TargetId == p.Id && intent.ObservedGeneration == w.Generation - 1
                    select audit.Id).Any())));
    }

    private static IQueryable<PostEnrichmentWork> CurrentLease(ExpertBridgeDbContext db, Claim claim) =>
        db.PostEnrichmentWork.Where(w => w.PostId == claim.PostId && w.Generation == claim.Generation &&
            w.Kind == claim.Kind && w.LeaseToken == claim.LeaseToken && w.CompletedAt == null);

    private Task<int> AcknowledgeAsync(IQueryable<PostEnrichmentWork> lease, CancellationToken ct)
    {
        var now = clock.GetUtcNow().UtcDateTime;
        return lease.ExecuteUpdateAsync(set => set.SetProperty(w => w.CompletedAt, now)
            .SetProperty(w => w.AvailableAt, (DateTime?)null).SetProperty(w => w.LeaseToken, (Guid?)null), ct);
    }

    private static async Task SavePostTagsAsync(ExpertBridgeDbContext db, string postId, PostCategorizerResponse result,
        CancellationToken ct)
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
        foreach (var raw in result.Tags.OrderBy(t => t.EnglishName, StringComparer.Ordinal))
        {
            var tag = known.Find(t => t.EnglishName == raw.EnglishName) ?? known.Find(t => t.ArabicName == raw.ArabicName);
            if (tag is null)
            {
                tag = new Tag { EnglishName = raw.EnglishName, ArabicName = raw.ArabicName, Description = raw.Description };
                db.Tags.Add(tag);
                known.Add(tag);
            }
            if (linked.Add(tag.Id)) db.PostTags.Add(new PostTag { PostId = postId, TagId = tag.Id });
        }
        // This intentionally does not write profile interests or publish the legacy cross-aggregate message.
        await db.SaveChangesAsync(ct);
    }

    private sealed record Claim(string PostId, long Generation, PostEnrichmentKind Kind, Guid LeaseToken, DateTime AvailableAt);
    private sealed record Input(string Title, string Body);
    private sealed record ModelResult(PostCategorizerResponse? Tags, Vector? Embedding);
}

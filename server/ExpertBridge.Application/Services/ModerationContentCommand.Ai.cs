using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Application.Services;

public sealed partial class ModerationContentCommand
{
    /// <summary>Commit the first AI decision for the exact reviewed input, without publishing external work.</summary>
    public Task<ModerationContentResult> ApplyAiDecisionAsync(ContentDeletionTargetKind kind, string targetId,
        long generation, DateTimeOffset expiresAt, TrustedModerationActor actor, bool isNegative,
        InappropriateLanguageDetectionResponse scores, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(scores);
        var operationId = DecisionOperationId(kind, targetId, generation);
        const string reason = "ai.community-guidelines";
        Validate(kind, targetId, actor, reason, operationId);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(generation);
        if (actor.Type != ContentDeletionActorType.Ai)
        {
            return Task.FromResult(new ModerationContentResult(ModerationContentStatus.UnauthorizedActor));
        }
        var decision = new AiDecision(isNegative, expiresAt, scores);
        return ExecuteAsync(new(kind, targetId, actor, reason, operationId, generation, null, decision), cancellationToken);
    }

    /// <summary>Cheap pre-check, before calling AI, that a decision could commit for this exact unprocessed revision.</summary>
    /// <remarks>
    /// Uses the same author and ancestry predicates the decision rechecks under its locks. Nothing is recorded for an
    /// ineligible revision: it stays unprocessed and becomes eligible again, at the same generation, once its author or
    /// ancestors are available again (an ancestor restore does not advance a descendant's generation).
    /// </remarks>
    public async Task<bool> CanApplyAiDecisionAsync(ContentDeletionTargetKind kind, string targetId, long generation,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(targetId);
        await using var db = await contextFactory.CreateDbContextAsync(cancellationToken);
        return await db.Database.CreateExecutionStrategy().ExecuteAsync(async ct =>
        {
            // Short read-only transaction: the shared predicates take FOR SHARE locks, released on rollback.
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
            var target = await (kind switch
            {
                ContentDeletionTargetKind.Post => db.Posts.IgnoreQueryFilters().Where(p => p.Id == targetId &&
                        p.ModerationGeneration == generation && !p.IsDeleted && !p.IsProcessed)
                    .Select(p => new ContentVisibilityLocks.CommentState(p.AuthorId, null, null, null)),
                ContentDeletionTargetKind.Comment => db.Comments.IgnoreQueryFilters().Where(c => c.Id == targetId &&
                        c.ModerationGeneration == generation && !c.IsDeleted && !c.IsProcessed)
                    .Select(c => new ContentVisibilityLocks.CommentState(c.AuthorId, c.PostId, c.JobPostingId, c.ParentCommentId)),
                _ => throw new ArgumentOutOfRangeException(nameof(kind))
            }).AsNoTracking().SingleOrDefaultAsync(ct);
            return target is not null &&
                await ContentVisibilityLocks.LockLiveAuthorAsync(db, target.AuthorId, ct, false) is not null &&
                (kind == ContentDeletionTargetKind.Post ||
                    await ContentVisibilityLocks.HasLiveAncestryAsync(db, targetId, target, ct, false));
        }, cancellationToken);
    }

    private static Guid DecisionOperationId(ContentDeletionTargetKind kind, string targetId, long generation)
    {
        // The composite primary key is authoritative. Use its deterministic, domain-separated projection for audit retries.
        var key = string.Create(CultureInfo.InvariantCulture, $"expertbridge/audited-ai/v1:{(int)kind}:{generation}:{targetId}");
        return new Guid(SHA256.HashData(Encoding.UTF8.GetBytes(key)).AsSpan(0, 16));
    }

    private bool HasExpired(Operation operation) => operation.AiDecision is { } decision &&
        (clock ?? TimeProvider.System).GetUtcNow() >= decision.ExpiresAt;

    private static Task<AiModerationDecisionRecord?> ReadAiDecisionAsync(ExpertBridgeDbContext db, Operation operation,
        CancellationToken ct) => db.AiModerationDecisions.AsNoTracking().SingleOrDefaultAsync(d =>
        d.TargetKind == operation.Kind && d.TargetId == operation.TargetId && d.Generation == operation.ExpectedGeneration, ct);

    private static ModerationContentResult ReplayAiDecision(Operation operation, TargetState target,
        AiModerationDecisionRecord committed)
    {
        if (target.ModerationGeneration != operation.ExpectedGeneration)
        {
            return new(ModerationContentStatus.StaleGeneration);
        }
        if (target.CurrentDeletionEventId != committed.DeletionEventId || target.IsDeleted != (committed.DeletionEventId is not null))
        {
            return new(ModerationContentStatus.AlreadyDeleted);
        }
        return (committed.DeletionEventId is not null) == operation.AiDecision!.IsNegative
            ? new(ModerationContentStatus.Replayed, committed.DeletionEventId)
            : new(ModerationContentStatus.OperationConflict);
    }

    private async Task WriteAiDecisionAsync(ExpertBridgeDbContext db, Operation operation, TargetState target,
        Guid? deletionEventId, CancellationToken ct)
    {
        var decision = operation.AiDecision!;
        var hidden = deletionEventId is not null;
        var written = operation.Kind == ContentDeletionTargetKind.Post
            ? await db.Posts.IgnoreQueryFilters().Where(p => p.Id == operation.TargetId &&
                    p.ModerationGeneration == operation.ExpectedGeneration && p.IsDeleted == hidden &&
                    p.CurrentDeletionEventId == deletionEventId)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.IsProcessed, true)
                    .SetProperty(p => p.IsSafeContent, !decision.IsNegative), ct)
            : await db.Comments.IgnoreQueryFilters().Where(c => c.Id == operation.TargetId &&
                    c.ModerationGeneration == operation.ExpectedGeneration && c.IsDeleted == hidden &&
                    c.CurrentDeletionEventId == deletionEventId)
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.IsProcessed, true)
                    .SetProperty(c => c.IsSafeContent, !decision.IsNegative), ct);
        if (written != 1)
        {
            throw new DbUpdateConcurrencyException("Locked moderation content no longer matched the AI decision.");
        }
        var contentType = operation.Kind == ContentDeletionTargetKind.Post ? ContentTypes.Post : ContentTypes.Comment;
        // Only a rejection awaits moderator review. A clean decision is recorded already resolved so the queue does
        // not grow with every passing revision; it can still be the reviewed basis of a manual Admin deletion.
        var report = new ModerationReport
        {
            ContentType = contentType, ContentId = operation.TargetId, AuthorId = target.AuthorId,
            ReportedBy = ReportedBy.Ai, IsNegative = decision.IsNegative, IsResolved = !decision.IsNegative,
            Reason = decision.IsNegative ? "Your content does not follow our Community Guidelines." : "No issues.",
            IdentityAttack = decision.Scores.IdentityAttack, Obscene = decision.Scores.Obscene, Insult = decision.Scores.Insult,
            SevereToxicity = decision.Scores.SevereToxicity, SexualExplicit = decision.Scores.SexualExplicit,
            Threat = decision.Scores.Threat, Toxicity = decision.Scores.Toxicity
        };
        db.ModerationReports.Add(report);
        db.AiModerationDecisions.Add(new AiModerationDecisionRecord
        {
            TargetKind = operation.Kind, TargetId = operation.TargetId, Generation = target.ModerationGeneration,
            ReportId = report.Id, DeletionEventId = deletionEventId, CleanFollowUpPending = !decision.IsNegative
        });
        if (!decision.IsNegative && operation.Kind == ContentDeletionTargetKind.Post)
        {
            await QueueMissingPostEnrichmentAsync(db, operation.TargetId, target.ModerationGeneration, null, ct);
        }
        await db.SaveChangesAsync(ct);
    }

    private async Task QueueMissingPostEnrichmentAsync(ExpertBridgeDbContext db, string postId, long generation,
        Guid? restoreEventId, CancellationToken ct)
    {
        // The command already holds the Post row lock until the outbox and source commit together.
        var state = await db.Posts.Where(p => p.Id == postId && p.ModerationGeneration == generation)
            .Select(p => new { p.IsProcessed, p.IsTagged, HasEmbedding = p.Embedding != null }).SingleAsync(ct);
        if (!state.IsProcessed) return;
        var availableAt = (clock ?? TimeProvider.System).GetUtcNow().UtcDateTime;
        if (!state.IsTagged) Queue(PostEnrichmentKind.Tags);
        if (!state.HasEmbedding) Queue(PostEnrichmentKind.Embedding);

        void Queue(PostEnrichmentKind kind) => db.PostEnrichmentWork.Add(new PostEnrichmentWork
        {
            PostId = postId, Generation = generation, Kind = kind,
            RestoreEventId = restoreEventId, AvailableAt = availableAt
        });
    }

    private sealed record AiDecision(bool IsNegative, DateTimeOffset ExpiresAt, InappropriateLanguageDetectionResponse Scores);
}

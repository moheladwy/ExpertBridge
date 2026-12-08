using ExpertBridge.Application.Services;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Worker.Services;

public interface IAiContentDetection
{
    Task<InappropriateLanguageDetectionResponse?> DetectAsync(string text);
}

/// <summary>Reads exact canonical input for a versioned work key before invoking AI, then commits through the shared command.</summary>
public sealed class AuditedAiModerationHandler(AuditedAiModerationReadiness readiness, ExpertBridgeDbContext db,
    IAiContentDetection detector, ModerationContentCommand command, IOptionsSnapshot<NsfwThresholds> thresholds,
    ILogger<AuditedAiModerationHandler> logger, AuditedPostEnrichmentMode enrichment, IPublishEndpoint publisher)
{
    public async Task HandleAsync(ContentDeletionTargetKind kind, string targetId, long? generation,
        DateTimeOffset? expiresAt, CancellationToken ct)
    {
        var actor = readiness.Actor;
        if (actor is null || !readiness.Accepts(targetId, generation, expiresAt))
        {
            return;
        }

        // The queue never supplies audited content text. The predicate and projection use a single database snapshot.
        var input = await (kind switch
        {
            ContentDeletionTargetKind.Post => db.Posts.Where(p => p.Id == targetId &&
                    p.ModerationGeneration == generation && !p.IsProcessed)
                .Select(p => p.Title + " " + p.Content),
            ContentDeletionTargetKind.Comment => db.Comments.Where(c => c.Id == targetId &&
                    c.ModerationGeneration == generation && !c.IsProcessed)
                .Select(c => c.Content),
            _ => throw new ArgumentOutOfRangeException(nameof(kind))
        }).SingleOrDefaultAsync(ct);
        if (input is null || !readiness.Accepts(targetId, generation, expiresAt))
        {
            return;
        }
        // A missing author or hidden/invalid ancestor would reject the decision at commit. Do not pay for an AI review of
        // a revision that cannot be decided now; it stays unprocessed and is reviewed once it becomes eligible again.
        if (!await command.CanApplyAiDecisionAsync(kind, targetId, generation!.Value, ct))
        {
            if (logger.IsEnabled(LogLevel.Information))
            {
                logger.LogInformation("AI moderation deferred ineligible {TargetKind} {TargetId}, generation {Generation}",
                    kind, targetId, generation);
            }
            return;
        }

        var scores = await detector.DetectAsync(input) ??
            throw new RemoteServiceCallFailedException("AI moderation returned no scores.");
        var negative = IsNegative(scores, thresholds.Value);
        var result = await command.ApplyAiDecisionAsync(kind, targetId, generation.Value, expiresAt!.Value, actor,
            negative, scores, ct);
        if (kind == ContentDeletionTargetKind.Post && !negative && !enrichment.IsEnabled &&
            result.Status is ModerationContentStatus.Applied or ModerationContentStatus.Replayed)
        {
            // Audited enrichment off: the clean revision is enriched by the legacy route (ID-only, re-checked there).
            await publisher.Publish(new TagPostMessage { PostId = targetId, IsJobPosting = false }, ct);
            await publisher.Publish(new EmbedPostMessage { PostId = targetId, IsJobPosting = false }, ct);
        }
        if (result.Status is (ModerationContentStatus.AuthorUnavailable or ModerationContentStatus.AncestryUnavailable) &&
            logger.IsEnabled(LogLevel.Information))
        {
            // Eligibility changed during review. No flags were written; a later delivery reviews it once eligible.
            logger.LogInformation("AI moderation of {TargetKind} {TargetId}, generation {Generation} became ineligible: {Status}",
                kind, targetId, generation, result.Status);
        }
    }

    internal static bool IsNegative(InappropriateLanguageDetectionResponse scores, NsfwThresholds thresholds) =>
        scores.Insult > thresholds.Insult || scores.SexualExplicit > thresholds.SexualExplicit ||
        scores.Toxicity > thresholds.Toxicity || scores.SevereToxicity > thresholds.SevereToxicity ||
        scores.Threat > thresholds.Threat || scores.IdentityAttack > thresholds.IdentityAttack || scores.Obscene > thresholds.Obscene;
}

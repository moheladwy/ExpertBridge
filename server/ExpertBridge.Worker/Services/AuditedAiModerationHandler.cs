using ExpertBridge.Application.Services;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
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
    ILogger<AuditedAiModerationHandler> logger)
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

        var scores = await detector.DetectAsync(input) ??
            throw new RemoteServiceCallFailedException("AI moderation returned no scores.");
        var result = await command.ApplyAiDecisionAsync(kind, targetId, generation!.Value, expiresAt!.Value, actor,
            IsNegative(scores, thresholds.Value), scores, ct);
        if (result.Status == ModerationContentStatus.MediaUnavailable)
        {
            // No flags were written; a later periodic delivery can retry after media eligibility is resolved.
            logger.LogWarning("AI moderation could not verify media for {TargetKind} {TargetId}, generation {Generation}",
                kind, targetId, generation);
        }
    }

    internal static bool IsNegative(InappropriateLanguageDetectionResponse scores, NsfwThresholds thresholds) =>
        scores.Insult > thresholds.Insult || scores.SexualExplicit > thresholds.SexualExplicit ||
        scores.Toxicity > thresholds.Toxicity || scores.SevereToxicity > thresholds.SevereToxicity ||
        scores.Threat > thresholds.Threat || scores.IdentityAttack > thresholds.IdentityAttack || scores.Obscene > thresholds.Obscene;
}

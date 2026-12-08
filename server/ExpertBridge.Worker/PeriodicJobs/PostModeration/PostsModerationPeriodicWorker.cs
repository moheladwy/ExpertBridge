// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Contract.Messages;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Quartz;

namespace ExpertBridge.Worker.PeriodicJobs.PostModeration;

/// <summary>
///     Retries unprocessed posts with the revision selected from the database, not legacy flags for downstream work.
///     While audited enrichment is off, also re-requests legacy tags/embeddings for eligible posts missing them.
/// </summary>
internal sealed class PostsModerationPeriodicWorker(ExpertBridgeDbContext db, IPublishEndpoint publisher,
    AuditedAiModerationReadiness readiness, AuditedPostEnrichmentMode enrichment) : IJob
{
    public async Task Execute(IJobExecutionContext context)
    {
        var ct = context.CancellationToken;
        var moderationOn = readiness.Actor is not null;
        if (moderationOn)
        {
            var expires = readiness.UtcNow + AuditedModerationWork.Lifetime;
            // Only currently public revisions: a deleted/banned author or hidden thread would be deferred by the
            // handler's pre-check on every period. Such revisions stay unprocessed and are selected again once public.
            var work = await db.PublicPosts().Where(p => !p.IsProcessed)
                .Select(p => new DetectInappropriatePostMessage
                {
                    PostId = p.Id, IsJobPosting = false, ModerationGeneration = p.ModerationGeneration,
                    ModerationExpiresAt = expires
                }).ToListAsync(ct);
            foreach (var target in work)
            {
                await publisher.Publish(target, ct);
            }
        }

        if (!enrichment.IsEnabled)
        {
            await LegacyPostEnrichment.RequeueMissingAsync(db, publisher, moderationOn, ct);
        }
    }
}

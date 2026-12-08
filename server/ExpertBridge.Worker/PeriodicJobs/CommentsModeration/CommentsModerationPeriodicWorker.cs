// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Contract.Messages;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Quartz;

namespace ExpertBridge.Worker.PeriodicJobs.CommentsModeration;

/// <summary>Retries unprocessed comments with the revision selected from the database, not legacy flags for downstream work.</summary>
internal sealed class CommentsModerationPeriodicWorker(ExpertBridgeDbContext db, IPublishEndpoint publisher,
    AuditedAiModerationReadiness readiness) : IJob
{
    public async Task Execute(IJobExecutionContext context)
    {
        if (readiness.Actor is null)
        {
            return;
        }
        var ct = context.CancellationToken;
        var expires = readiness.UtcNow + AuditedModerationWork.Lifetime;
        // Only currently public revisions: an unavailable author or hidden thread/ancestor would be deferred by the
        // handler's pre-check on every period. Such revisions stay unprocessed and are selected again once public.
        var work = await db.PublicComments().Where(c => !c.IsProcessed)
            .Select(c => new DetectInappropriateCommentMessage
            {
                CommentId = c.Id, ModerationGeneration = c.ModerationGeneration, ModerationExpiresAt = expires
            }).ToListAsync(ct);
        foreach (var target in work)
        {
            await publisher.Publish(target, ct);
        }
    }
}

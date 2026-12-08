// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Contract.Messages;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Quartz;

namespace ExpertBridge.Worker.PeriodicJobs.PostModeration;

/// <summary>Retries unprocessed posts with the revision selected from the database, not legacy flags for downstream work.</summary>
internal sealed class PostsModerationPeriodicWorker(ExpertBridgeDbContext db, IPublishEndpoint publisher,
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
        var work = await db.Posts.Where(p => !p.IsProcessed)
            .Select(p => new DetectInappropriatePostMessage
            {
                PostId = p.Id, IsJobPosting = false, ModerationGeneration = p.ModerationGeneration, ModerationExpiresAt = expires
            }).ToListAsync(ct);
        foreach (var target in work)
        {
            await publisher.Publish(target, ct);
        }
    }
}

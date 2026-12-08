// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Contract.Messages;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Worker.Services;
using MassTransit;

namespace ExpertBridge.Worker.Consumers;

/// <summary>Handles versioned AI moderation for comments on posts and job postings.</summary>
public sealed class InappropriateCommentDetectionConsumer(AuditedAiModerationHandler moderation)
    : IConsumer<DetectInappropriateCommentMessage>
{
    public Task Consume(ConsumeContext<DetectInappropriateCommentMessage> context)
    {
        var comment = context.Message;
        return moderation.HandleAsync(ContentDeletionTargetKind.Comment, comment.CommentId, comment.ModerationGeneration,
            comment.ModerationExpiresAt, context.CancellationToken);
    }
}

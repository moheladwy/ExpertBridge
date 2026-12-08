// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Contract.Messages;
using ExpertBridge.Worker.Services;
using MassTransit;

namespace ExpertBridge.Worker.Consumers;

/// <summary>
///     Consumer that orchestrates the post-processing pipeline by publishing messages
///     for inappropriate content detection.
/// </summary>
/// <remarks>
///     This consumer receives post processing requests and publishes them to the
///     inappropriate content detection queue for moderation.
/// </remarks>
public sealed class PostProcessingPipelineConsumer : IConsumer<PostProcessingPipelineMessage>
{
    /// <summary>
    ///     Logger instance for logging processing events and errors.
    /// </summary>
    private readonly ILogger<PostProcessingPipelineConsumer> _logger;

    /// <summary>
    ///     Endpoint for publishing messages to the message broker.
    /// </summary>
    private readonly IPublishEndpoint _publishEndpoint;
    private readonly AuditedAiModerationReadiness _readiness;
    private readonly AuditedPostEnrichmentMode _enrichment;

    /// <summary>
    ///     Initializes a new instance of the <see cref="PostProcessingPipelineConsumer" /> class.
    /// </summary>
    /// <param name="logger">The logger instance for diagnostic logging.</param>
    /// <param name="publishEndpoint">The publish endpoint for sending messages to the broker.</param>
    /// <param name="readiness">The default-off audited Post readiness gate.</param>
    /// <param name="enrichment">Whether the audited outbox, rather than the legacy routes, enriches regular Posts.</param>
    public PostProcessingPipelineConsumer(
        ILogger<PostProcessingPipelineConsumer> logger,
        IPublishEndpoint publishEndpoint,
        AuditedAiModerationReadiness readiness,
        AuditedPostEnrichmentMode enrichment)
    {
        _logger = logger;
        _publishEndpoint = publishEndpoint;
        _readiness = readiness;
        _enrichment = enrichment;
    }

    /// <summary>
    ///     Consumes a post processing pipeline message and publishes it for inappropriate content detection.
    /// </summary>
    /// <param name="context">The consume context containing the post processing message.</param>
    /// <returns>A task representing the asynchronous operation.</returns>
    public async Task Consume(ConsumeContext<PostProcessingPipelineMessage> context)
    {
        var post = context.Message;
        if (!post.IsJobPosting)
        {
            if (_readiness.Actor is null)
            {
                // AI moderation off (default): with audited enrichment also off, tags and embeddings still follow
                // each saved revision. ID-only requests; the legacy route reads and re-checks the current revision.
                if (!_enrichment.IsEnabled && !string.IsNullOrWhiteSpace(post.PostId))
                {
                    await _publishEndpoint.Publish(new TagPostMessage { PostId = post.PostId, IsJobPosting = false },
                        context.CancellationToken);
                    await _publishEndpoint.Publish(new EmbedPostMessage { PostId = post.PostId, IsJobPosting = false },
                        context.CancellationToken);
                }
                return;
            }
            if (!_readiness.Accepts(post.PostId, post.ModerationGeneration, post.ModerationExpiresAt))
            {
                return;
            }
            await _publishEndpoint.Publish(new DetectInappropriatePostMessage
            {
                PostId = post.PostId, IsJobPosting = false,
                ModerationGeneration = post.ModerationGeneration, ModerationExpiresAt = post.ModerationExpiresAt
            }, context.CancellationToken);
            return;
        }
        try
        {
            _logger.LogDebug("Processing PostId: {PostId}", post.PostId);

            _logger.LogDebug("Publishing DetectInappropriatePostMessage for PostId: {PostId}", post.PostId);
            await _publishEndpoint.Publish(
                new DetectInappropriatePostMessage
                {
                    IsJobPosting = post.IsJobPosting,
                    PostId = post.PostId,
                    Title = post.Title,
                    Content = post.Content,
                    AuthorId = post.AuthorId
                }, context.CancellationToken);

            _logger.LogDebug("Finished processing PostId: {PostId}", post.PostId);
        }
        catch (Exception e)
        {
            _logger.LogError(e, "Error processing PostId: {PostId}", context.Message.PostId);
        }
    }
}

// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Diagnostics.CodeAnalysis;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Notifications;
using ExpertBridge.Notifications.Models;
using ExpertBridge.Worker.Services;
using MassTransit;

namespace ExpertBridge.Worker.Consumers;

/// <summary>Persists broker notification batches before attempting recipient-scoped realtime delivery.</summary>
public sealed class NotificationSendingPipelineConsumer(
    ILogger<NotificationSendingPipelineConsumer> logger,
    NotificationDeliveryStore deliveryStore,
    RecipientRealtimePublisher realtimePublisher) : IConsumer<SendNotificationsRequestMessage>
{
    /// <summary>The single deadline shared by every realtime send after the batch has committed.</summary>
    public static readonly TimeSpan DefaultRealtimeFanoutTimeout = TimeSpan.FromSeconds(10);

    /// <summary>Upper bound on simultaneous backplane sends for one (possibly large) committed batch.</summary>
    public const int MaxConcurrentRealtimeSends = 8;

    /// <summary>Overrides <see cref="DefaultRealtimeFanoutTimeout"/>; tests shorten it.</summary>
    internal TimeSpan RealtimeFanoutTimeout { get; init; } = DefaultRealtimeFanoutTimeout;

    /// <inheritdoc />
    public async Task Consume(ConsumeContext<SendNotificationsRequestMessage> context)
    {
        ArgumentNullException.ThrowIfNull(context);
        var items = context.Message?.Notifications ?? throw new ArgumentException("A notification batch is required.");
        if (items.Count == 0)
        {
            return;
        }

        if (context.MessageId is not { } messageId || messageId == Guid.Empty)
        {
            throw new ArgumentException("A nonempty notification batch requires a broker message ID.");
        }

        var cancellationToken = context.CancellationToken;
        cancellationToken.ThrowIfCancellationRequested();
        var notifications = items.Select(MapNotification).ToArray();
        var persisted = await deliveryStore.PersistAsync(messageId, notifications, cancellationToken);

        // The batch is committed: one deadline (also ended by shutdown) bounds the whole best-effort fanout so a
        // stalled backplane cannot hold this delivery slot, and nothing after this point faults the batch.
        using var fanoutDeadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        fanoutDeadline.CancelAfter(RealtimeFanoutTimeout);
        var deadline = fanoutDeadline.Token;
        await Parallel.ForEachAsync(persisted,
            new ParallelOptions { MaxDegreeOfParallelism = MaxConcurrentRealtimeSends },
            async (notification, _) => await TrySendRealtimeAsync(notification, deadline));
    }

    [SuppressMessage("Design", "CA1031", Justification = "Realtime failures after commit must not retry the batch or block later recipients.")]
    private async Task TrySendRealtimeAsync(Notification notification, CancellationToken deadline)
    {
        if (deadline.IsCancellationRequested)
        {
            logger.LogWarning("Realtime delivery skipped for notification {NotificationId} after the fanout deadline",
                notification.Id);
            return;
        }

        try
        {
            await realtimePublisher.SendNotificationAsync(notification.RecipientId, new NotificationResponse
            {
                Id = notification.Id,
                ActionUrl = notification.ActionUrl,
                CreatedAt = notification.CreatedAt ?? DateTime.UtcNow,
                IconActionUrl = notification.IconActionUrl,
                IconUrl = notification.IconUrl,
                IsRead = notification.IsRead,
                Message = notification.Message,
                RecipientId = notification.RecipientId
            }, deadline);
        }
        catch (Exception failure)
        {
            // Do not log preview text or backplane exception details.
            logger.LogWarning("Realtime delivery failed for notification {NotificationId} ({FailureType})",
                notification.Id, failure.GetType().Name);
        }
    }

    private static Notification MapNotification(SendNotificationMessage item)
    {
        if (item is null || string.IsNullOrEmpty(item.RecipientId) || item.Message is null)
        {
            throw new ArgumentException("Each notification requires a recipient ID and message.");
        }

        return new Notification
        {
            RecipientId = item.RecipientId,
            SenderId = item.SenderId,
            Message = NotificationPreview.Format(item.Message),
            ActionUrl = item.ActionUrl,
            IconUrl = NotificationPreview.FitOptionalIcon(item.IconUrl),
            IconActionUrl = item.IconActionUrl,
            IsRead = item.IsRead
        };
    }
}

using System.Data;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using Microsoft.EntityFrameworkCore;
using NotificationResponse = ExpertBridge.Notifications.Models.NotificationResponse;

namespace ExpertBridge.Api.Services;

public sealed partial class JobService
{
    private async Task<T> ExecuteLifecycleWriteAsync<T>(Func<ExpertBridgeDbContext, Task<T>> write, CancellationToken ct)
    {
        var strategy = _dbContext.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync(async token =>
        {
            await using var db = await _dbFactory.CreateDbContextAsync(token);
            await using var transaction = db.Database.IsRelational()
                ? await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, token)
                : await db.Database.BeginTransactionAsync(token);
            var result = await write(db);
            await transaction.CommitAsync(token);
            return result;
        }, ct);
    }

    private static Task<Job?> FindVisibleParticipantJobAsync(ExpertBridgeDbContext db, string actorId, string jobId,
        bool authorOnly, CancellationToken ct) => db.Jobs.AsNoTracking().Include(j => j.Worker).Include(j => j.Author)
        .SingleOrDefaultAsync(j => j.Id == jobId && (j.AuthorId == actorId || (!authorOnly && j.WorkerId == actorId)), ct);

    private static Notification? AddLifecycleNotice(ExpertBridgeDbContext db, string senderId, string recipientId,
        string message, string actionUrl)
    {
        if (string.IsNullOrWhiteSpace(senderId) || string.IsNullOrWhiteSpace(recipientId) || senderId == recipientId)
        {
            return null;
        }
        var notice = new Notification
        {
            SenderId = senderId, RecipientId = recipientId, Message = NotificationPreview.Format(message),
            ActionUrl = actionUrl, IsRead = false
        };
        db.Notifications.Add(notice);
        return notice;
    }

    private async Task PublishSavedNoticeAsync(Notification? notice)
    {
        if (notice is null || _realtimeNotifications is null) return;

        try
        {
            await _realtimeNotifications.SendNotificationAsync(notice.RecipientId, new NotificationResponse
            {
                Id = notice.Id, RecipientId = notice.RecipientId, Message = notice.Message,
                CreatedAt = notice.CreatedAt ?? DateTime.UtcNow, ActionUrl = notice.ActionUrl,
                IconUrl = notice.IconUrl, IconActionUrl = notice.IconActionUrl, IsRead = notice.IsRead
            });
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "Could not deliver saved job notification {NotificationId}", notice.Id);
        }
    }

    private async Task NotifyJobAcceptedBestEffortAsync(Job job, Profile actor, Profile recipient)
    {
        try
        {
            await _notifications.NotifyJobAcceptedAsync(job, actor, recipient);
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "Could not deliver job acceptance notification for {JobId}", job.Id);
        }
    }
}

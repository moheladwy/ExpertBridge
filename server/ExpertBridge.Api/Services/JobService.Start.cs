using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Exceptions;
using Microsoft.EntityFrameworkCore;
using BadHttpRequestException = ExpertBridge.Core.Exceptions.BadHttpRequestException;

namespace ExpertBridge.Api.Services;

public sealed partial class JobService
{
    private async Task<JobResponse> StartJobAsync(string workerId, string jobId, CancellationToken ct)
    {
        (JobResponse Job, Notification? Notice) started;
        try
        {
            started = await ExecuteLifecycleWriteAsync<(JobResponse, Notification?)>(async db =>
            {
                var job = await db.Jobs.Include(j => j.Author).Include(j => j.Worker)
                    .SingleOrDefaultAsync(j => j.Id == jobId && (j.AuthorId == workerId || j.WorkerId == workerId), ct)
                    ?? throw new JobNotFoundException();
                if (job.WorkerId != workerId)
                {
                    throw new BadHttpRequestException("You are not allowed to set this job status.");
                }
                if (job.Status == JobStatusEnum.InProgress) return (job.SelectJobResponseFromFullJob(), null);
                if (job.Status != JobStatusEnum.Accepted)
                {
                    throw new BadHttpRequestException(
                        $"Job status cannot change from {job.Status} to {JobStatusEnum.InProgress} for this participant.");
                }

                // Match PostgreSQL timestamp precision in both the first response and fresh replays.
                var now = DateTime.UtcNow;
                now = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
                job.Status = JobStatusEnum.InProgress;
                job.UpdatedAt = now;
                job.StartedAt = now;
                var notice = AddLifecycleNotice(db, workerId, job.AuthorId,
                    $"{job.Worker.FirstName} started your job: {job.Title}", $"/my-jobs/{job.Id}");
                await db.SaveChangesAsync(ct);
                return (job.SelectJobResponseFromFullJob(), notice);
            }, ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct);
            var job = await db.Jobs.AsNoTracking().Include(j => j.Author).Include(j => j.Worker)
                .SingleOrDefaultAsync(j => j.Id == jobId && j.WorkerId == workerId, ct)
                ?? throw new JobNotFoundException();
            if (job.Status == JobStatusEnum.InProgress) return job.SelectJobResponseFromFullJob();
            throw new BadHttpRequestException("The job status changed before it could be updated. Refresh and retry.");
        }
        await PublishSavedNoticeAsync(started.Notice);
        return started.Job;
    }
}

using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.JobApplications;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using BadHttpRequestException = ExpertBridge.Core.Exceptions.BadHttpRequestException;

namespace ExpertBridge.Api.Services;

internal sealed class JobApplicationConflictException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

public sealed partial class JobService
{
    /// <summary>Hires an applicant or returns the authorized, visible linked job on replay.</summary>
    public async Task<JobResponse> AcceptApplicationAsync(Profile hirer, string applicationId,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(hirer);
        var result = await DecideApplicationAsync(hirer.Id, applicationId, reject: false, ct);
        if (result.CreatedJob is { } job)
        {
            await NotifyJobAcceptedBestEffortAsync(job, job.Author, job.Worker);
        }
        return result.Job!;
    }

    /// <summary>Rejects a live application belonging to the posting owner.</summary>
    public async Task RejectApplicationAsync(Profile hirer, string applicationId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(hirer);
        var result = await DecideApplicationAsync(hirer.Id, applicationId, reject: true, ct);
        await PublishSavedNoticeAsync(result.Notice);
    }

    private sealed record ApplicationDecision(JobResponse? Job = null, Job? CreatedJob = null, Notification? Notice = null);

    private async Task<ApplicationDecision> DecideApplicationAsync(string hirerId, string applicationId,
        bool reject, CancellationToken ct)
    {
        try
        {
            return await ExecuteLifecycleWriteAsync<ApplicationDecision>(async db =>
            {
                if (!reject && await ResolveApplicationHireAsync(db, hirerId, applicationId, ct) is { } existing)
                {
                    return new(Job: existing);
                }

                var source = OwnedApplications(db, hirerId, applicationId);
                var postingId = await source.Select(a => a.JobPostingId).SingleOrDefaultAsync(ct);
                // Share locks serialize parent hides without serializing all applications to the same posting.
                // IsRelational() is false only for the EF InMemory unit tests; production always takes the lock,
                // and the PostgreSQL integration tests are the coverage for it.
                if (postingId is null || (db.Database.IsRelational() && await db.Database.SqlQuery<string>($"""
                    SELECT "Id" AS "Value" FROM public."JobPostings"
                    WHERE "Id" = {postingId} AND "AuthorId" = {hirerId} AND NOT "IsDeleted" FOR SHARE
                    """).SingleOrDefaultAsync(ct) is null))
                {
                    return await ResolveUnavailableApplicationAsync(db, hirerId, applicationId, reject, ct);
                }

                var application = await source.Where(a => a.JobPostingId == postingId)
                    .Include(a => a.JobPosting).ThenInclude(p => p.Author)
                    .Include(a => a.Applicant).SingleOrDefaultAsync(ct);
                if (application is null)
                {
                    return await ResolveUnavailableApplicationAsync(db, hirerId, applicationId, reject, ct);
                }
                if (await ClassifyApplicationAsync(db, application, hirerId, reject, ct) is { } terminal)
                {
                    return terminal;
                }

                var posting = application.JobPosting;
                if (reject)
                {
                    // PostgreSQL stores microseconds; keep the tracked concurrency token equal to the saved value.
                    var now = DateTime.UtcNow;
                    application.RejectedAt = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMicrosecond));
                    var notice = AddLifecycleNotice(db, hirerId, application.ApplicantId,
                        $"{posting.Author.FirstName} declined your application for: {posting.Title}", $"/job/{postingId}");
                    await db.SaveChangesAsync(ct);
                    return new(Notice: notice);
                }

                if (decimal.Round(application.OfferedCost, 2) != application.OfferedCost)
                {
                    throw new BadHttpRequestException(
                        "The application has an offered cost with more than two decimal places and cannot be accepted without changing the agreed amount.");
                }

                var job = new Job
                {
                    Area = posting.Area, AuthorId = hirerId, Description = posting.Content,
                    WorkerId = application.ApplicantId, Worker = application.Applicant, Author = posting.Author,
                    Title = posting.Title, ActualCost = application.OfferedCost, JobPostingId = postingId,
                    Status = JobStatusEnum.Accepted
                };
                application.Job = job;
                application.JobId = job.Id;
                var response = await CreateJobInternalAsync(job, db, ct);
                return new(Job: response, CreatedJob: job);
            }, ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            // ExecuteLifecycleWriteAsync has already disposed the losing transaction and its tracker.
            await using var db = await _dbFactory.CreateDbContextAsync(ct);
            if (!reject && await ResolveApplicationHireAsync(db, hirerId, applicationId, ct) is { } existing)
            {
                return new(Job: existing);
            }
            var application = await OwnedApplications(db, hirerId, applicationId)
                .AsNoTracking().SingleOrDefaultAsync(ct);
            if (application is null)
            {
                return await ResolveUnavailableApplicationAsync(db, hirerId, applicationId, reject, ct);
            }
            return await ClassifyApplicationAsync(db, application, hirerId, reject, ct)
                ?? throw new BadHttpRequestException("The job application changed. Refresh and retry.");
        }
    }

    private static IQueryable<JobApplication> OwnedApplications(ExpertBridgeDbContext db, string hirerId, string id) =>
        db.JobApplications.Where(a => a.Id == id && a.JobPosting.AuthorId == hirerId && !a.JobPosting.IsDeleted);

    private static async Task<ApplicationDecision> ResolveUnavailableApplicationAsync(ExpertBridgeDbContext db,
        string hirerId, string applicationId, bool reject, CancellationToken ct) =>
        !reject && await ResolveApplicationHireAsync(db, hirerId, applicationId, ct) is { } existing
            ? new(Job: existing) : throw ApplicationNotFound();

    private static JobApplicationNotFoundException ApplicationNotFound() => new("Job application not found.");

    private static async Task<JobResponse?> ResolveApplicationHireAsync(ExpertBridgeDbContext db, string hirerId,
        string applicationId, CancellationToken ct)
    {
        var jobId = await db.JobApplications.IgnoreQueryFilters()
            .Where(a => a.Id == applicationId).Select(a => a.JobId).SingleOrDefaultAsync(ct);
        if (jobId is null) return null;

        var job = await FindVisibleParticipantJobAsync(db, hirerId, jobId, authorOnly: true, ct);
        return job?.SelectJobResponseFromFullJob() ?? throw ApplicationNotFound();
    }

    private static async Task<ApplicationDecision?> ClassifyApplicationAsync(ExpertBridgeDbContext db,
        JobApplication application, string hirerId, bool reject, CancellationToken ct)
    {
        if (application.JobId is not null)
        {
            if (reject) throw new JobApplicationConflictException("application_already_hired", "This applicant has already been hired.");
            return await ResolveUnavailableApplicationAsync(db, hirerId, application.Id, reject: false, ct);
        }
        if (application.RejectedAt is not null)
        {
            if (!reject) throw new JobApplicationConflictException("application_rejected", "This application was rejected.");
            return new();
        }

        // Unlinked jobs created by the legacy hire path cannot establish which application they came from.
        if (await db.Jobs.IgnoreQueryFilters().AnyAsync(j =>
                j.AuthorId == hirerId && j.WorkerId == application.ApplicantId
                && (j.JobPostingId == null || j.JobPostingId == application.JobPostingId)
                && (j.CreatedAt == null || application.CreatedAt == null || j.CreatedAt >= application.CreatedAt)
                && !db.JobOffers.IgnoreQueryFilters().Any(offer => offer.JobId == j.Id)
                && !db.JobApplications.IgnoreQueryFilters().Any(source => source.JobId == j.Id), ct))
        {
            throw new JobApplicationConflictException("application_hire_unverified",
                "A matching legacy job may already exist. Contact support to reconcile the application.");
        }
        return null;
    }
}

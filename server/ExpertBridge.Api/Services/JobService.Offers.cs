using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using BadHttpRequestException = ExpertBridge.Core.Exceptions.BadHttpRequestException;

namespace ExpertBridge.Api.Services;

public sealed partial class JobService
{
    /// <summary>Withdraws an offer that belongs to the hirer and has not become a job.</summary>
    public async Task WithdrawOfferAsync(Profile hirer, string offerId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(hirer);
        // Retain the observed intent even when the provider re-executes the transaction.
        bool? originallyDeclined = null;
        Notification? notice;
        try
        {
            notice = await ExecuteLifecycleWriteAsync<Notification?>(async db =>
            {
                var offer = await OwnedOffers(db, hirer.Id, offerId).SingleOrDefaultAsync(ct)
                    ?? throw new JobOfferNotFoundException("Job offer not found.");
                GuardWithdrawable(offer);
                if (offer.IsDeleted) return null;
                if (originallyDeclined is false && offer.IsDeclined) throw WithdrawalChanged();
                originallyDeclined ??= offer.IsDeclined;

                if (!offer.IsDeclined && await HasUnlinkedOfferContractAsync(db, offer, ct))
                {
                    throw UnverifiedOfferJob();
                }

                offer.IsDeleted = true;
                offer.DeletedAt = DateTime.UtcNow;
                var pendingNotice = offer.IsDeclined ? null : AddLifecycleNotice(db, hirer.Id, offer.WorkerId,
                    $"{offer.Author.FirstName} withdrew the offer for: {offer.Title}", "/offers?tab=received");
                await db.SaveChangesAsync(ct);
                return pendingNotice;
            }, ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct);
            var current = await OwnedOffers(db, hirer.Id, offerId).AsNoTracking().SingleOrDefaultAsync(ct);
            if (current is { IsDeleted: true, JobId: null, IsAccepted: false }) return;
            throw WithdrawalChanged();
        }
        await PublishSavedNoticeAsync(notice);
    }

    /// <summary>Accepts an offer as its worker, atomically creating the job, chat, and source link.</summary>
    public async Task<JobResponse> AcceptOfferAsync(Profile workerProfile, string offerId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(workerProfile);
        var workerId = workerProfile.Id;
        bool? originallyDeclined = null;
        OfferAcceptance result;
        try
        {
            result = await ExecuteLifecycleWriteAsync<OfferAcceptance>(async db =>
            {
                var offer = await WorkerOffers(db, workerId, offerId).Include(o => o.Author).Include(o => o.Worker)
                    .SingleOrDefaultAsync(ct);
                if (offer is null)
                {
                    if (originallyDeclined is not null) throw AcceptanceChanged();
                    throw new JobOfferNotFoundException("Job offer not found.");
                }
                if (offer.JobId is not null)
                {
                    return new(await ResolveOfferJobAsync(db, workerId, offer.JobId, ct)
                        ?? throw new JobOfferNotFoundException("Job offer not found."));
                }
                if (originallyDeclined is not null && originallyDeclined != offer.IsDeclined) throw AcceptanceChanged();
                originallyDeclined ??= offer.IsDeclined;
                if (offer.IsAccepted)
                {
                    throw new BadHttpRequestException(
                        "This legacy offer is already marked accepted but has no linked job. Contact support before retrying.");
                }
                if (await HasUnlinkedOfferContractAsync(db, offer, ct)) throw UnverifiedOfferJob();

                var job = new Job
                {
                    Area = offer.Area, AuthorId = offer.AuthorId, Author = offer.Author, Worker = offer.Worker,
                    Description = offer.Description, WorkerId = workerId, Title = offer.Title,
                    ActualCost = offer.Budget, Status = JobStatusEnum.Accepted
                };
                offer.Job = job;
                offer.JobId = job.Id;
                offer.IsAccepted = true;
                offer.IsDeclined = false;
                return new(await CreateJobInternalAsync(job, db, ct), job);
            }, ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            await using var db = await _dbFactory.CreateDbContextAsync(ct);
            var jobId = await WorkerOffers(db, workerId, offerId).Select(o => o.JobId).SingleOrDefaultAsync(ct);
            return jobId is not null && await ResolveOfferJobAsync(db, workerId, jobId, ct) is { } existing
                ? existing : throw AcceptanceChanged();
        }
        if (result.CreatedJob is { } job)
        {
            await NotifyJobAcceptedBestEffortAsync(job, job.Worker, job.Author);
        }
        return result.Job;
    }

    private sealed record OfferAcceptance(JobResponse Job, Job? CreatedJob = null);

    private static IQueryable<JobOffer> OwnedOffers(ExpertBridgeDbContext db, string hirerId, string offerId) =>
        db.JobOffers.IgnoreQueryFilters().Where(o => o.Id == offerId && o.AuthorId == hirerId).Include(o => o.Author);

    private static IQueryable<JobOffer> WorkerOffers(ExpertBridgeDbContext db, string workerId, string offerId) =>
        db.JobOffers.Where(o => o.Id == offerId && o.WorkerId == workerId);

    private static async Task<JobResponse?> ResolveOfferJobAsync(ExpertBridgeDbContext db, string workerId, string jobId,
        CancellationToken ct) => (await db.Jobs.AsNoTracking().Include(j => j.Worker).Include(j => j.Author)
        .SingleOrDefaultAsync(j => j.Id == jobId && j.WorkerId == workerId, ct))?.SelectJobResponseFromFullJob();

    private static void GuardWithdrawable(JobOffer offer)
    {
        if (offer.JobId is not null || offer.IsAccepted)
        {
            throw new BadHttpRequestException("An accepted job offer cannot be withdrawn.");
        }
    }

    private static BadHttpRequestException WithdrawalChanged() =>
        new("The job offer changed before it could be withdrawn. Refresh and retry.");

    private static BadHttpRequestException AcceptanceChanged() =>
        new("The job offer changed before it could be accepted. Refresh and retry.");

    private static BadHttpRequestException UnverifiedOfferJob() => new(
        "A matching legacy job already exists. Contact support to reconcile the offer before retrying.");

    // Older versions created the job before the separate offer-status request, without a source link.
    private static Task<bool> HasUnlinkedOfferContractAsync(ExpertBridgeDbContext db, JobOffer offer, CancellationToken ct)
    {
        // Offer budgets are unconstrained numeric, but a job stores numeric(18,2), which PostgreSQL rounds half away
        // from zero; compare against the amount the legacy job would actually have stored.
        var storedCost = decimal.Round(offer.Budget, 2, MidpointRounding.AwayFromZero);
        return db.Jobs.IgnoreQueryFilters().AnyAsync(j =>
            j.JobPostingId == null && j.AuthorId == offer.AuthorId && j.WorkerId == offer.WorkerId
            && j.Title == offer.Title && j.Description == offer.Description && j.Area == offer.Area
            && j.ActualCost == storedCost && j.StartedAt != null && j.CreatedAt >= offer.CreatedAt
            && !db.JobOffers.IgnoreQueryFilters().Any(source => source.JobId == j.Id)
            && !db.JobApplications.IgnoreQueryFilters().Any(source => source.JobId == j.Id), ct);
    }
}

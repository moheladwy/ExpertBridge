using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Requests.CreateJobOffer;
using ExpertBridge.Contract.Requests.UpdateJobStatus;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using BadHttpRequestException = ExpertBridge.Core.Exceptions.BadHttpRequestException;

namespace ExpertBridge.Api.Services;

/// <summary>
///     Provides comprehensive job lifecycle management including offers, applications, and job execution tracking.
/// </summary>
/// <remarks>
///     This service orchestrates the complete job workflow from initial offer through completion,
///     managing the state transitions between job postings, applications, offers, and active jobs.
///     **Job Lifecycle States:**
///     **1. Job Posting → Job Application:**
///     - Client posts job requirement (JobPostingService)
///     - Contractors apply with cover letter and bid
///     - Client reviews applications
///     - Client accepts application → Creates Job + Chat
///     **2. Job Offer (Direct Approach):**
///     - Client sends direct offer to contractor
///     - Contractor accepts/declines offer
///     - Acceptance → Creates Job + Chat
///     **3. Active Job:**
///     - Job record created with budget, timeline
///     - Private chat opened for coordination
///     - Work progresses with updates in chat
///     - Completion marked, payment processed
///     **Architecture Integration:**
///     - JobPostingService: Manages job postings and applications
///     - MessagingService: Handles chat communications
///     - NotificationFacade: Sends real-time notifications
///     - Chat: Created automatically when job accepted
///     **Database Relationships:**
///     <code>
/// JobPosting (1) → (N) JobApplication
/// JobApplication (1) → (1) Job (when accepted)
/// JobOffer (1) → (1) Job (when accepted)
/// Job (1) → (1) Chat (private conversation)
/// Job (N) → (1) Profile (Author/Hirer)
/// Job (N) → (1) Profile (Worker/Contractor)
/// </code>
///     **Key Flows:**
///     **Application Acceptance:**
///     <code>
/// Client → AcceptApplicationAsync(applicationId)
///   ↓
/// Create Job entity
///   ↓
/// Create Chat entity
///   ↓
/// Notify contractor
///   ↓
/// Return JobResponse
/// </code>
///     **Offer Acceptance:**
///     <code>
/// Contractor → AcceptOfferAsync(offerId)
///   ↓
/// Verify offer ownership
///   ↓
/// Create Job + Chat
///   ↓
/// Notify client
///   ↓
/// Return JobResponse
/// </code>
///     **Security Patterns:**
///     - Offers: Only worker can accept their own offers
///     - Applications: Only job posting author can accept applications
///     - Jobs: Only participants (hirer/worker) can access job details
///     - Self-offers prevented (cannot offer job to yourself)
///     **Notification Integration:**
///     - Job offer created → Notify contractor
///     - Offer accepted → Notify client
///     - Application accepted → Notify contractor
///     - Job milestones → Notify both parties
///     **Future Enhancements:**
///     - Escrow payment integration
///     - Milestone tracking and partial payments
///     - Job completion verification
///     - Rating and review system
///     - Dispute resolution workflow
///     - Job cancellation with refunds
///     Registered as scoped service with per-request lifetime.
/// </remarks>
public sealed partial class JobService
{
    private readonly IValidator<CreateJobOfferRequest> _createJobOfferValidator;
    private readonly ExpertBridgeDbContext _dbContext;
    private readonly IDbContextFactory<ExpertBridgeDbContext> _dbFactory;
    private readonly ILogger<JobService> _logger;
    private readonly NotificationFacade _notifications;
    private readonly RecipientRealtimePublisher? _realtimeNotifications;
    private readonly IValidator<UpdateJobStatusRequest> _updateJobStatusValidator;

    /// <summary>
    ///     Initializes a new instance of the <see cref="JobService" /> class.
    /// </summary>
    /// <param name="dbContext">The database context for job and related entity operations.</param>
    /// <param name="dbFactory">Creates isolated contexts for retryable lifecycle writes.</param>
    /// <param name="notifications">The notification facade for real-time alerts.</param>
    /// <param name="logger">The logger for diagnostic information.</param>
    /// <param name="createJobOfferValidator">The validator for job offer creation requests.</param>
    /// <param name="updateJobStatusValidator">The validator for job status update requests.</param>
    /// <param name="realtimeNotifications">The publisher for notifications already persisted by the API.</param>
    public JobService(
        ExpertBridgeDbContext dbContext,
        IDbContextFactory<ExpertBridgeDbContext> dbFactory,
        NotificationFacade notifications,
        ILogger<JobService> logger,
        IValidator<CreateJobOfferRequest> createJobOfferValidator,
        IValidator<UpdateJobStatusRequest> updateJobStatusValidator,
        RecipientRealtimePublisher? realtimeNotifications = null)
    {
        _dbContext = dbContext;
        _dbFactory = dbFactory;
        _notifications = notifications;
        _realtimeNotifications = realtimeNotifications;
        _logger = logger;
        _createJobOfferValidator = createJobOfferValidator;
        _updateJobStatusValidator = updateJobStatusValidator;
    }

    /// <summary>
    ///     Retrieves all jobs where the user is either the client (hirer) or the contractor (worker).
    /// </summary>
    /// <param name="userProfile">The profile of the user requesting their jobs.</param>
    /// <returns>
    ///     A task representing the asynchronous operation, containing a list of <see cref="JobResponse" />
    ///     objects for all jobs where the user is a participant.
    /// </returns>
    /// <remarks>
    ///     **Query Scope:**
    ///     Returns jobs where userProfile.Id matches either:
    ///     - Job.AuthorId (user is the client/hirer)
    ///     - Job.WorkerId (user is the contractor/worker)
    ///     **Use Cases:**
    ///     - "My Jobs" dashboard showing active and completed work
    ///     - Income/expense tracking
    ///     - Job history and portfolio building
    ///     **Example:**
    ///     <code>
    /// [HttpGet("my-jobs")]
    /// public async Task&lt;IActionResult&gt; GetMyJobs()
    /// {
    ///     var profile = await _userService.GetCurrentUserProfileOrThrowAsync();
    ///     var jobs = await _jobService.GetMyJobsAsync(profile);
    ///     return Ok(jobs);
    /// }
    /// </code>
    /// </remarks>
    public async Task<List<JobResponse>> GetMyJobsAsync(Profile userProfile)
    {
        var jobs = await _dbContext.Jobs
            .Include(j => j.Worker)
            .Include(j => j.Author)
            .Where(j => j.AuthorId == userProfile.Id || j.WorkerId == userProfile.Id)
            .SelectJobResponseFromFullJob()
            .ToListAsync();

        return jobs;
    }

    /// <summary>
    ///     Retrieves a specific job by ID if the user is a participant (hirer or worker).
    /// </summary>
    /// <param name="userProfile">The profile of the user requesting the job details.</param>
    /// <param name="jobId">The unique identifier of the job to retrieve.</param>
    /// <returns>
    ///     A task representing the asynchronous operation, containing the <see cref="JobResponse" />.
    /// </returns>
    /// <exception cref="JobNotFoundException">
    ///     Thrown when the job doesn't exist or the user is not authorized to access it.
    /// </exception>
    /// <remarks>
    ///     **Authorization:**
    ///     User must be either the hirer (AuthorId) or worker (WorkerId) to access job details.
    ///     **Included Data:**
    ///     - Job details (title, budget, dates)
    ///     - Worker profile information
    ///     - Author/client profile information
    ///     - Chat reference for communication
    /// </remarks>
    public async Task<JobResponse> GetJobByIdAsync(Profile userProfile, string jobId)
    {
        var job = await _dbContext.Jobs
            .Include(j => j.Worker)
            .Include(j => j.Author)
            .Where(j => j.Id == jobId
                        && (j.AuthorId == userProfile.Id || j.WorkerId == userProfile.Id))
            .SelectJobResponseFromFullJob()
            .FirstOrDefaultAsync();

        if (job == null)
        {
            throw new JobNotFoundException();
        }

        return job;
    }

    /// <summary>
    ///     Creates a direct job offer from a client to a specific contractor.
    /// </summary>
    /// <param name="clientProfile">The profile of the client making the offer.</param>
    /// <param name="request">The job offer details including contractor ID, budget, and description.</param>
    /// <returns>
    ///     A task representing the asynchronous operation, containing the created <see cref="JobOfferResponse" />.
    /// </returns>
    /// <exception cref="ProfileNotFoundException">Thrown when the contractor profile is not found.</exception>
    /// <exception cref="BadHttpRequestException">
    ///     Thrown when trying to offer a job to yourself or duplicate offer exists.
    /// </exception>
    /// <remarks>
    ///     **Direct Offer Flow:**
    ///     Client → CreateJobOfferAsync → Contractor receives notification → Contractor accepts/declines
    ///     **Validation:**
    ///     - Contractor profile must exist
    ///     - Cannot offer job to yourself
    ///     - Cannot create duplicate offers (same client, worker, title)
    ///     **Business Rules:**
    ///     - Offer remains pending until contractor responds
    ///     - Client can create multiple offers to different contractors
    ///     - Offers are separate from job posting applications
    ///     **Notification:**
    ///     Contractor receives real-time notification of new offer.
    ///     **Example:**
    ///     <code>
    /// var offer = await _jobService.CreateJobOfferAsync(clientProfile, new CreateJobOfferRequest
    /// {
    ///     WorkerId = contractorId,
    ///     Title = "Website Redesign",
    ///     Description = "Modernize company website",
    ///     Budget = 5000,
    ///     Area = "Web Development"
    /// });
    /// </code>
    /// </remarks>
    public async Task<JobOfferResponse> CreateJobOfferAsync(
        Profile clientProfile,
        CreateJobOfferRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(clientProfile);

        // Validate request using FluentValidation
        var validationResult = await _createJobOfferValidator.ValidateAsync(request);
        if (!validationResult.IsValid)
        {
            throw new ValidationException(validationResult.Errors);
        }

        var contractorProfile = await _dbContext.Profiles
            .Include(p => p.User)
            .FirstOrDefaultAsync(p => p.Id == request.WorkerId);

        if (contractorProfile == null)
        {
            throw new ProfileNotFoundException("Contractor profile not found.");
        }

        if (clientProfile.Id == contractorProfile.Id)
        {
            throw new BadHttpRequestException("Cannot initiate a job offer to yourself.");
        }

        var existingOffer = await _dbContext.JobOffers
            .AnyAsync(o =>
                o.AuthorId == clientProfile.Id
                && o.WorkerId == contractorProfile.Id
                && o.Title == request.Title.Trim());

        if (existingOffer)
        {
            throw new BadHttpRequestException("You have already made an offer for this job.");
        }

        var offer = new JobOffer
        {
            Title = request.Title,
            Description = request.Description,
            Budget = request.Budget,
            Area = request.Area,
            AuthorId = clientProfile.Id,
            WorkerId = contractorProfile.Id,
            Author = clientProfile,
            Worker = contractorProfile
        };

        await _dbContext.JobOffers.AddAsync(offer);
        await _dbContext.SaveChangesAsync();

        try
        {
            await _notifications.NotifyJobOfferCreatedAsync(offer);
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "Could not deliver job offer notification for {OfferId}", offer.Id);
        }

        return offer.SelectJobOfferResponseFromEntity();
    }

    /// <summary>
    ///     Retrieves all pending job offers created by the user (where user is the client).
    /// </summary>
    /// <param name="userProfile">The profile of the user (client) who created the offers.</param>
    /// <returns>
    ///     A task representing the asynchronous operation, containing a list of pending <see cref="JobOfferResponse" />
    ///     objects.
    /// </returns>
    /// <remarks>
    ///     **Filter Criteria:**
    ///     - AuthorId = userProfile.Id (offers created by this user)
    ///     - IsDeclined = false (not declined)
    ///     - IsAccepted = false (not accepted)
    ///     **Use Case:**
    ///     Displays offers awaiting contractor response in client's dashboard.
    /// </remarks>
    public async Task<List<JobOfferResponse>> GetMyOffersAsync(Profile userProfile)
    {
        var offers = await _dbContext.JobOffers
            .Include(o => o.Worker)
            .Where(o => o.AuthorId == userProfile.Id
                        && !o.IsDeclined && !o.IsAccepted)
            .SelectJobOfferResponseFromEntity()
            .ToListAsync();

        return offers;
    }

    /// <summary>
    ///     Retrieves all job offers received by the user (where user is the contractor).
    /// </summary>
    /// <param name="userProfile">The profile of the user (contractor) receiving the offers.</param>
    /// <returns>
    ///     A task representing the asynchronous operation, containing a list of <see cref="JobOfferResponse" /> objects
    ///     including accepted, declined, and pending offers.
    /// </returns>
    /// <remarks>
    ///     **Filter Criteria:**
    ///     - WorkerId = userProfile.Id (offers sent to this contractor)
    ///     - Includes all statuses (pending, accepted, declined)
    ///     **Use Case:**
    ///     Shows all job opportunities offered to the contractor.
    /// </remarks>
    public async Task<List<JobOfferResponse>> GetReceivedOffersAsync(Profile userProfile)
    {
        var offers = await _dbContext.JobOffers
            .Include(o => o.Author)
            .Where(o => o.WorkerId == userProfile.Id)
            .SelectJobOfferResponseFromEntity()
            .ToListAsync();

        return offers;
    }

    private const string OfferAccepted = "accepted";
    private const string OfferDeclined = "declined";

    /// <summary>
    ///     Updates the status of a job offer (accept or decline) by the contractor.
    /// </summary>
    /// <param name="jobOfferId">The unique identifier of the job offer.</param>
    /// <param name="worker">The profile of the contractor responding to the offer.</param>
    /// <param name="request">The status update request containing "accepted" or other status.</param>
    /// <returns>
    ///     A task representing the asynchronous operation, containing the updated <see cref="JobOfferResponse" />.
    /// </returns>
    /// <exception cref="JobOfferNotFoundException">
    ///     Thrown when the offer doesn't exist or the worker is not the intended recipient.
    /// </exception>
    /// <remarks>
    ///     **Status Logic:**
    ///     - "accepted": Sets IsAccepted=true, IsDeclined=false
    ///     - "declined": Sets IsDeclined=true
    ///     - Any other value is rejected with a validation error before the offer is read or changed
    ///     **Authorization:**
    ///     Only the intended worker (WorkerId) can update the offer status.
    ///     Accepting routes through the same job creation path as <see cref="AcceptOfferAsync"/> so the accepted
    ///     response flag and the linked job remain consistent. Declining only updates the response flags.
    /// </remarks>
    public async Task<JobOfferResponse> UpdateJobOfferStatusAsync(
        string jobOfferId,
        Profile worker,
        UpdateJobStatusRequest request)
    {
        ArgumentException.ThrowIfNullOrEmpty(jobOfferId);
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(worker);

        // Validate request using FluentValidation
        var validationResult = await _updateJobStatusValidator.ValidateAsync(request);
        if (!validationResult.IsValid)
        {
            throw new ValidationException(validationResult.Errors);
        }

        // The shared validator also serves job lifecycle labels; an offer response is only ever one of these two.
        if (request.Status is not (OfferAccepted or OfferDeclined))
        {
            throw new ValidationException([
                new FluentValidation.Results.ValidationFailure(nameof(request.Status),
                    $"Status must be \"{OfferAccepted}\" or \"{OfferDeclined}\".")
            ]);
        }

        if (request.Status == OfferAccepted)
        {
            await AcceptOfferAsync(worker, jobOfferId);
            var accepted = await WorkerOffers(_dbContext, worker.Id, jobOfferId).AsNoTracking()
                .Include(o => o.Author).Include(o => o.Worker).SingleOrDefaultAsync()
                ?? throw new JobOfferNotFoundException("Job offer not found.");
            return accepted.SelectJobOfferResponseFromEntity();
        }

        var offer = await WorkerOffers(_dbContext, worker.Id, jobOfferId)
            .Include(o => o.Author).Include(o => o.Worker).SingleOrDefaultAsync()
            ?? throw new JobOfferNotFoundException("Job offer not found.");
        if (offer.JobId != null || offer.IsAccepted)
        {
            throw new BadHttpRequestException("An accepted job offer cannot be declined.");
        }
        if (offer.IsDeclined) return offer.SelectJobOfferResponseFromEntity();

        offer.IsDeclined = true;
        try
        {
            await _dbContext.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            _dbContext.Entry(offer).State = EntityState.Detached;
            await using var db = await _dbFactory.CreateDbContextAsync();
            var committed = await WorkerOffers(db, worker.Id, jobOfferId).AsNoTracking()
                .Include(o => o.Author).Include(o => o.Worker).SingleOrDefaultAsync();
            return committed is { IsDeclined: true, IsAccepted: false, JobId: null }
                ? committed.SelectJobOfferResponseFromEntity()
                : throw new BadHttpRequestException("The job offer changed before it could be declined. Refresh and retry.");
        }
        try
        {
            await _notifications.NotifyJobOfferDeclinedAsync(offer, offer.Worker);
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "Could not deliver declined offer notification for {OfferId}", offer.Id);
        }
        return offer.SelectJobOfferResponseFromEntity();
    }

    /// <summary>Applies a documented job lifecycle transition for the authorized participant.</summary>
    public async Task<JobResponse> UpdateJobLifecycleStatusAsync(
        Profile actor,
        string jobId,
        UpdateJobStatusRequest request,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(actor);
        ArgumentException.ThrowIfNullOrEmpty(jobId);
        ArgumentNullException.ThrowIfNull(request);

        var validationResult = await _updateJobStatusValidator.ValidateAsync(request);
        if (!validationResult.IsValid)
        {
            throw new ValidationException(validationResult.Errors);
        }

        if (!Enum.TryParse<JobStatusEnum>(request.Status.Trim(), ignoreCase: true, out var requestedStatus)
            || !Enum.IsDefined(requestedStatus))
        {
            throw new BadHttpRequestException("The requested job status is not valid.");
        }

        if (requestedStatus == JobStatusEnum.InProgress)
        {
            return await StartJobAsync(actor.Id, jobId, ct);
        }

        var job = await _dbContext.Jobs
            .Include(j => j.Author)
            .Include(j => j.Worker)
            .FirstOrDefaultAsync(j => j.Id == jobId
                                      && (j.AuthorId == actor.Id || j.WorkerId == actor.Id));

        if (job == null)
        {
            throw new JobNotFoundException();
        }

        var isWorker = job.WorkerId == actor.Id;
        var isHirer = job.AuthorId == actor.Id;
        var actorMayRequestStatus = requestedStatus switch
        {
            JobStatusEnum.PendingClientApproval => isWorker,
            JobStatusEnum.Completed => isHirer,
            _ => false
        };

        if (!actorMayRequestStatus)
        {
            throw new BadHttpRequestException("You are not allowed to set this job status.");
        }

        if (job.Status == requestedStatus)
        {
            return job.SelectJobResponseFromFullJob();
        }

        var validTransition = (job.Status, requestedStatus) switch
        {
            (JobStatusEnum.InProgress, JobStatusEnum.PendingClientApproval) when isWorker => true,
            (JobStatusEnum.PendingClientApproval, JobStatusEnum.Completed) when isHirer => true,
            _ => false
        };

        if (!validTransition)
        {
            throw new BadHttpRequestException(
                $"Job status cannot change from {job.Status} to {requestedStatus} for this participant.");
        }

        job.Status = requestedStatus;
        job.UpdatedAt = DateTime.UtcNow;
        if (requestedStatus == JobStatusEnum.Completed)
        {
            job.IsCompleted = true;
            job.EndedAt = job.UpdatedAt;
        }

        Notification? approvalNotice = null;
        if (requestedStatus == JobStatusEnum.PendingClientApproval)
        {
            // Commit the notification with the transition; delivery failures cannot lose the approval request.
            approvalNotice = NotificationFacade.CreateJobPendingApprovalNotification(job, job.Worker);
            _dbContext.Notifications.Add(approvalNotice);
        }

        try
        {
            await _dbContext.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            if (approvalNotice is not null)
            {
                _dbContext.Entry(approvalNotice).State = EntityState.Detached;
            }

            var entry = _dbContext.Entry(job);
            await entry.ReloadAsync();
            if (entry.State != EntityState.Detached && !job.IsDeleted && job.Status == requestedStatus)
            {
                return job.SelectJobResponseFromFullJob();
            }

            throw new BadHttpRequestException("The job status changed before it could be updated. Refresh and retry.");
        }

        await PublishSavedNoticeAsync(approvalNotice);
        if (requestedStatus == JobStatusEnum.Completed)
        {
            try
            {
                await _notifications.NotifyJobCompletedAsync(job, job.Author);
            }
            catch (Exception exception)
            {
                _logger.LogWarning(exception, "Could not deliver job status notification for {JobId}", job.Id);
            }
        }

        return job.SelectJobResponseFromFullJob();
    }

    /// <summary>
    ///     Internal helper method that creates a Job entity and associated Chat atomically.
    /// </summary>
    /// <param name="job">The partially constructed Job entity to save.</param>
    /// <returns>
    ///     A task representing the asynchronous operation, containing the created <see cref="JobResponse" />.
    /// </returns>
    /// <remarks>
    ///     **Atomic Operations:**
    ///     1. Create Chat (HirerId, WorkerId)
    ///     2. Associate Job with Chat
    ///     3. Save both entities together
    ///     **Why Separate Method:**
    ///     - Reused by AcceptOfferAsync and AcceptApplicationAsync
    ///     - Ensures consistent Job + Chat creation pattern
    ///     - Single transaction for data consistency
    ///     **Job Initialization:**
    ///     Caller provides:
    ///     - Title, Description, Area, Budget/ActualCost
    ///     - AuthorId (hirer), WorkerId (contractor)
    ///     - Author/Worker navigation properties
    ///     **Chat Setup:**
    ///     - HirerId = Job.AuthorId (client)
    ///     - WorkerId = Job.WorkerId (contractor)
    ///     - Chat.JobId set automatically by EF relationship
    ///     This method is private as it should only be called internally after proper validation.
    /// </remarks>
    private static async Task<JobResponse> CreateJobInternalAsync(
        Job job, ExpertBridgeDbContext db, CancellationToken ct = default)
    {
        job.Chat = new Chat { HirerId = job.AuthorId, WorkerId = job.WorkerId };
        db.Jobs.Add(job);
        await db.SaveChangesAsync(ct);

        return job.SelectJobResponseFromFullJob();
    }
}

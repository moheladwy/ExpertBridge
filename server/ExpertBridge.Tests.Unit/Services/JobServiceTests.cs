using Microsoft.EntityFrameworkCore.Infrastructure;
using System.Reflection;
using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Notifications;
using FluentValidation;
using MassTransit;
using Microsoft.Extensions.Logging.Abstractions;

namespace ExpertBridge.Tests.Unit.Services;

public sealed class JobServiceTests
{
    [Fact]
    public async Task AcceptApplicationAsync_NotifiesApplicantAfterJobIsSaved()
    {
        using var db = InMemoryDbContextFixture.Create();
        var (hirer, applicant, posting, application) = CreateApplication();
        db.Profiles.AddRange(hirer, applicant);
        db.JobPostings.Add(posting);
        db.JobApplications.Add(application);
        await db.SaveChangesAsync();
        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var proxy = (PublishEndpointProxy)(object)publisher;
        var service = CreateService(db, publisher);

        await service.AcceptApplicationAsync(hirer, application.Id);

        var message = proxy.PublishedMessage.ShouldBeOfType<SendNotificationsRequestMessage>();
        message.Notifications.Single().RecipientId.ShouldBe(applicant.Id);
        message.Notifications.Single().ActionUrl.ShouldBe($"/my-jobs/{db.Jobs.Single().Id}");
    }

    [Theory]
    [InlineData(675)]
    [InlineData(1125)]
    public async Task AcceptApplicationAsync_UsesOfferedCostAndReturnsAcceptedJobOnRetry(int offeredCost)
    {
        using var db = InMemoryDbContextFixture.Create();
        var (hirer, applicant, posting, application) = CreateApplication();
        application.OfferedCost = offeredCost;
        db.Profiles.AddRange(hirer, applicant);
        db.JobPostings.Add(posting);
        db.JobApplications.Add(application);
        await db.SaveChangesAsync();

        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var proxy = (PublishEndpointProxy)(object)publisher;
        var service = new JobService(db, new TestContextFactory(db), new NotificationFacade(publisher), NullLogger<JobService>.Instance,
            new InlineValidator<CreateJobOfferRequest>(), new InlineValidator<UpdateJobStatusRequest>());

        var firstResult = await service.AcceptApplicationAsync(hirer, application.Id);
        var retryResult = await service.AcceptApplicationAsync(hirer, application.Id);

        firstResult.ActualCost.ShouldBe((decimal)offeredCost);
        retryResult.ActualCost.ShouldBe((decimal)offeredCost);
        firstResult.StartedAt.ShouldBeNull();
        retryResult.StartedAt.ShouldBeNull();
        db.ChangeTracker.Clear();
        db.Jobs.Single().ActualCost.ShouldBe((decimal)offeredCost);
        retryResult.Id.ShouldBe(firstResult.Id);
        retryResult.Status.ShouldBe(JobStatusEnum.Accepted);
        db.Jobs.Count().ShouldBe(1);
        proxy.PublishedMessages.Count.ShouldBe(1);
    }

    [Fact]
    public async Task AcceptOfferAsync_MarksOfferAcceptedAndReturnsSameJobOnRetry()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("hirer");
        var worker = CreateProfile("worker");
        var offer = new JobOffer
        {
            Id = "offer", Title = "Build a site", Description = "Description", Budget = 900m,
            Area = "Remote", AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker
        };
        db.Profiles.AddRange(hirer, worker);
        db.JobOffers.Add(offer);
        await db.SaveChangesAsync();

        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var service = CreateService(db, publisher);

        var firstResult = await service.AcceptOfferAsync(worker, offer.Id);
        var retryResult = await service.AcceptOfferAsync(worker, offer.Id);

        firstResult.Id.ShouldBe(retryResult.Id);
        firstResult.Status.ShouldBe(JobStatusEnum.Accepted);
        firstResult.StartedAt.ShouldBeNull();
        db.ChangeTracker.Clear();
        // The worker's received list shows the accepted offer with its project (#479).
        var offerResponse = (await service.GetReceivedOffersAsync(worker)).Single(o => o.Id == offer.Id);
        offerResponse.IsAccepted.ShouldBeTrue();
        offerResponse.IsDeclined.ShouldBeFalse();
        offerResponse.JobId.ShouldBe(firstResult.Id);
        // The hirer's sent list keeps the accepted offer with the same project.
        var sent = (await service.GetMyOffersAsync(hirer)).Single(o => o.Id == offer.Id);
        sent.IsAccepted.ShouldBeTrue();
        sent.JobId.ShouldBe(firstResult.Id);
        db.ChangeTracker.Clear();
        var persistedOffer = await db.JobOffers.SingleAsync(o => o.Id == offer.Id);
        persistedOffer.IsAccepted.ShouldBeTrue();
        persistedOffer.IsDeclined.ShouldBeFalse();
        db.Jobs.Count().ShouldBe(1);
        ((PublishEndpointProxy)(object)publisher).PublishedMessages.Count.ShouldBe(1);
    }

    [Fact]
    public async Task UpdateJobOfferStatusAsync_RefusesAcceptance_WhichOnlyTheAcceptEndpointPerforms()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("status-accept-hirer");
        var worker = CreateProfile("status-accept-worker");
        var offer = await SeedOfferAsync(db, hirer, worker);
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());

        var error = await Should.ThrowAsync<FluentValidation.ValidationException>(() =>
            service.UpdateJobOfferStatusAsync(offer.Id, worker, new UpdateJobStatusRequest { Status = "accepted" }));

        error.Errors.ShouldContain(e => e.ErrorMessage.Contains("/accept", StringComparison.Ordinal));
        db.ChangeTracker.Clear();
        db.Jobs.Count().ShouldBe(0);
        var persisted = await db.JobOffers.SingleAsync(o => o.Id == offer.Id);
        persisted.IsAccepted.ShouldBeFalse();
        (await service.GetReceivedOffersAsync(worker)).Single().JobId.ShouldBeNull();
    }

    [Fact]
    public async Task AcceptOfferAsync_RejectsLegacyAcceptedOfferWithoutLinkInsteadOfCreatingAnotherJob()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("legacy-accepted-hirer");
        var worker = CreateProfile("legacy-accepted-worker");
        var offer = await SeedOfferAsync(db, hirer, worker);
        offer.IsAccepted = true;
        await db.SaveChangesAsync();
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());

        var error = await Should.ThrowAsync<ExpertBridge.Core.Exceptions.BadHttpRequestException>(
            () => service.AcceptOfferAsync(worker, offer.Id));

        error.Message.ShouldContain("already marked accepted");
        db.Jobs.Count().ShouldBe(0);
    }

    [Fact]
    public async Task UpdateJobOfferStatusAsync_DoesNotClearLegacyAcceptedFlagWhenDeclined()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("legacy-decline-hirer");
        var worker = CreateProfile("legacy-decline-worker");
        var offer = await SeedOfferAsync(db, hirer, worker);
        offer.IsAccepted = true;
        await db.SaveChangesAsync();
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());

        await Should.ThrowAsync<ExpertBridge.Core.Exceptions.BadHttpRequestException>(() =>
            service.UpdateJobOfferStatusAsync(offer.Id, worker, new UpdateJobStatusRequest { Status = "declined" }));

        db.ChangeTracker.Clear();
        var persisted = await db.JobOffers.SingleAsync(o => o.Id == offer.Id);
        persisted.IsAccepted.ShouldBeTrue();
        persisted.IsDeclined.ShouldBeFalse();
    }

    [Fact]
    public async Task UpdateJobOfferStatusAsync_LegacyAcceptedStatusRetryDoesNotCreateAnotherJob()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("legacy-status-hirer");
        var worker = CreateProfile("legacy-status-worker");
        var offer = await SeedOfferAsync(db, hirer, worker);
        offer.IsAccepted = true;
        var legacyJob = new Job
        {
            Id = "legacy-job", Title = offer.Title, Description = offer.Description, Area = offer.Area,
            ActualCost = offer.Budget, AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker,
            Status = JobStatusEnum.Offered
        };
        var chat = new Chat { HirerId = hirer.Id, Hirer = hirer, WorkerId = worker.Id, Worker = worker, Job = legacyJob };
        legacyJob.Chat = chat;
        db.Chats.Add(chat);
        db.Jobs.Add(legacyJob);
        await db.SaveChangesAsync();
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());

        var error = await Should.ThrowAsync<ExpertBridge.Core.Exceptions.BadHttpRequestException>(() =>
            service.AcceptOfferAsync(worker, offer.Id));

        error.Message.ShouldContain("legacy offer");
        db.Jobs.Count().ShouldBe(1);
        db.JobOffers.Single().JobId.ShouldBeNull();
    }

    [Fact]
    public async Task UpdateJobOfferStatusAsync_DoesNotDuplicateJobIfOldAcceptDidNotMarkOfferAccepted()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("rollover-hirer");
        var worker = CreateProfile("rollover-worker");
        var offer = await SeedOfferAsync(db, hirer, worker);
        var legacyJob = new Job
        {
            Title = offer.Title, Description = offer.Description, Area = offer.Area,
            ActualCost = offer.Budget, AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker,
            Status = JobStatusEnum.Accepted, StartedAt = DateTime.UtcNow
        };
        legacyJob.Chat = new Chat { HirerId = hirer.Id, WorkerId = worker.Id };
        db.Jobs.Add(legacyJob);
        await db.SaveChangesAsync();
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());

        await Should.ThrowAsync<ExpertBridge.Core.Exceptions.BadHttpRequestException>(() =>
            service.AcceptOfferAsync(worker, offer.Id));

        db.ChangeTracker.Clear();
        db.Jobs.Single().Id.ShouldBe(legacyJob.Id);
        db.JobOffers.Single().JobId.ShouldBeNull();
    }

    [Fact]
    public async Task AcceptApplicationAsync_RejectsUnrepresentableOfferedCostWithoutRoundingIt()
    {
        using var db = InMemoryDbContextFixture.Create();
        var (hirer, applicant, posting, application) = CreateApplication();
        application.OfferedCost = 123.456m;
        db.Profiles.AddRange(hirer, applicant);
        db.JobPostings.Add(posting);
        db.JobApplications.Add(application);
        await db.SaveChangesAsync();
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());

        await Should.ThrowAsync<ExpertBridge.Core.Exceptions.BadHttpRequestException>(
            () => service.AcceptApplicationAsync(hirer, application.Id));

        db.Jobs.Count().ShouldBe(0);
        (await db.JobApplications.SingleAsync(a => a.Id == application.Id)).OfferedCost.ShouldBe(123.456m);
    }

    [Fact]
    public async Task AcceptOfferAsync_ReturnsTheCommittedJobWhenNotificationDeliveryFails()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("notification-hirer");
        var worker = CreateProfile("notification-worker");
        var offer = new JobOffer
        {
            Id = "notification-offer", Title = "Build a site", Description = "Description", Budget = 900m,
            Area = "Remote", AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker
        };
        db.Profiles.AddRange(hirer, worker);
        db.JobOffers.Add(offer);
        await db.SaveChangesAsync();

        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        ((PublishEndpointProxy)(object)publisher).ThrowOnPublish = true;
        var service = CreateService(db, publisher);

        var result = await service.AcceptOfferAsync(worker, offer.Id);

        result.Id.ShouldNotBeNullOrEmpty();
        db.Jobs.Count().ShouldBe(1);
    }

    [Fact]
    public async Task UpdateJobLifecycleStatusAsync_FollowsDocumentedActorsAndNotifiesOnceOnCompletion()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("lifecycle-hirer");
        var worker = CreateProfile("lifecycle-worker");
        var job = new Job
        {
            Id = "lifecycle-job", Title = "Build a site", Description = "Description", Area = "Remote",
            ActualCost = 900m, AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker,
            Status = JobStatusEnum.Accepted
        };
        var chat = new Chat { HirerId = hirer.Id, Hirer = hirer, WorkerId = worker.Id, Worker = worker, Job = job };
        job.Chat = chat;
        db.Profiles.AddRange(hirer, worker);
        db.Chats.Add(chat);
        db.Jobs.Add(job);
        await db.SaveChangesAsync();
        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var proxy = (PublishEndpointProxy)(object)publisher;
        var service = CreateService(db, publisher);

        var inProgress = await service.UpdateJobLifecycleStatusAsync(
            worker, job.Id, new UpdateJobStatusRequest { Status = "InProgress" });
        // Production uses a fresh scoped context on the next HTTP command.
        db.ChangeTracker.Clear();
        var pendingApproval = await service.UpdateJobLifecycleStatusAsync(
            worker, job.Id, new UpdateJobStatusRequest { Status = "PendingClientApproval" });
        var completed = await service.UpdateJobLifecycleStatusAsync(
            hirer, job.Id, new UpdateJobStatusRequest { Status = "Completed" });
        var retry = await service.UpdateJobLifecycleStatusAsync(
            hirer, job.Id, new UpdateJobStatusRequest { Status = "Completed" });

        inProgress.Status.ShouldBe(JobStatusEnum.InProgress);
        inProgress.StartedAt.ShouldNotBeNull();
        pendingApproval.Status.ShouldBe(JobStatusEnum.PendingClientApproval);
        completed.Status.ShouldBe(JobStatusEnum.Completed);
        completed.IsCompleted.ShouldBeTrue();
        completed.EndedAt.ShouldNotBeNull();
        completed.IsPaid.ShouldBeFalse();
        retry.Id.ShouldBe(completed.Id);
        db.ChangeTracker.Clear();
        var notices = await db.Notifications.ToListAsync();
        var startNotice = Assert.Single(notices, n => n.Message.Contains("started your job:", StringComparison.Ordinal));
        startNotice.Message.ShouldBe($"{worker.FirstName} started your job: {job.Title}");
        startNotice.SenderId.ShouldBe(worker.Id);
        startNotice.RecipientId.ShouldBe(hirer.Id);
        startNotice.ActionUrl.ShouldBe($"/my-jobs/{job.Id}");
        startNotice.IsRead.ShouldBeFalse();
        startNotice.IconUrl.ShouldBeNull();
        var approvalNotice = Assert.Single(notices, n => n.Message.Contains("submitted your job for approval", StringComparison.Ordinal));
        approvalNotice.RecipientId.ShouldBe(hirer.Id);
        notices.Count.ShouldBe(2);
        proxy.PublishedMessages.Single().ShouldBeOfType<SendNotificationsRequestMessage>()
            .Notifications.Single().RecipientId.ShouldBe(worker.Id);
    }

    [Fact]
    public async Task SubmitForApproval_PersistsOneInAppNotificationEvenWhenBrokerFails()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("durable-hirer");
        var worker = CreateProfile("durable-worker");
        var job = new Job
        {
            Title = "Build a site", Description = "Description", Area = "Remote", ActualCost = 675m,
            AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker,
            Status = JobStatusEnum.InProgress, StartedAt = DateTime.UtcNow
        };
        job.Chat = new Chat { HirerId = hirer.Id, WorkerId = worker.Id };
        db.Jobs.Add(job);
        await db.SaveChangesAsync();
        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        ((PublishEndpointProxy)(object)publisher).ThrowOnPublish = true;
        var service = CreateService(db, publisher);
        var request = new UpdateJobStatusRequest { Status = "PendingClientApproval" };

        await service.UpdateJobLifecycleStatusAsync(worker, job.Id, request);
        await service.UpdateJobLifecycleStatusAsync(worker, job.Id, request);

        db.ChangeTracker.Clear();
        (await db.Jobs.SingleAsync()).Status.ShouldBe(JobStatusEnum.PendingClientApproval);
        var notification = await db.Notifications.SingleAsync();
        notification.RecipientId.ShouldBe(hirer.Id);
        notification.ActionUrl.ShouldBe($"/my-jobs/{job.Id}");
        notification.IsRead.ShouldBeFalse();
    }

    public class PublishEndpointProxy : DispatchProxy
    {
        public object? PublishedMessage { get; private set; }
        public List<object?> PublishedMessages { get; } = [];
        public bool ThrowOnPublish { get; set; }
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == "Publish")
            {
                if (ThrowOnPublish)
                {
                    throw new InvalidOperationException("Notification broker is unavailable.");
                }

                PublishedMessage = args?.FirstOrDefault();
                PublishedMessages.Add(PublishedMessage);
                return Task.CompletedTask;
            }
            throw new NotSupportedException($"Unexpected publish endpoint call: {targetMethod?.Name}");
        }
    }

    [Fact]
    public async Task WithdrawOffer_SoftDeletesAnUnacceptedOffer()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("withdraw-hirer");
        var worker = CreateProfile("withdraw-worker");
        var offer = await SeedOfferAsync(db, hirer, worker);
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());
        await service.WithdrawOfferAsync(hirer, offer.Id);

        db.ChangeTracker.Clear();
        db.JobOffers.IgnoreQueryFilters().Single().IsDeleted.ShouldBeTrue();
        var notice = Assert.Single(await db.Notifications.ToListAsync());
        notice.RecipientId.ShouldBe(worker.Id);
        notice.SenderId.ShouldBe(hirer.Id);
        notice.Message.ShouldBe($"{hirer.FirstName} withdrew the offer for: {offer.Title}");
        notice.ActionUrl.ShouldBe("/offers?tab=received");
        notice.IsRead.ShouldBeFalse();
    }

    [Fact]
    public async Task WithdrawOffer_LeavesAcceptedOfferAndJobInPlace()
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = CreateProfile("accepted-hirer");
        var worker = CreateProfile("accepted-worker");
        var offer = await SeedOfferAsync(db, hirer, worker);
        var service = CreateService(db, DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>());
        var job = await service.AcceptOfferAsync(worker, offer.Id);

        await Should.ThrowAsync<ExpertBridge.Core.Exceptions.BadHttpRequestException>(
            () => service.WithdrawOfferAsync(hirer, offer.Id));

        db.ChangeTracker.Clear();
        db.JobOffers.Single().JobId.ShouldBe(job.Id);
        db.Jobs.Count().ShouldBe(1);
    }

    private static async Task<JobOffer> SeedOfferAsync(ExpertBridgeDbContext db, Profile hirer, Profile worker)
    {
        var offer = new JobOffer
        {
            Title = "Build a site", Description = "Description", Budget = 900m, Area = "Remote",
            AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker
        };
        db.JobOffers.Add(offer);
        await db.SaveChangesAsync();
        return offer;
    }

    private static JobService CreateService(ExpertBridgeDbContext db, IPublishEndpoint publisher) =>
        new(db, new TestContextFactory(db), new NotificationFacade(publisher), NullLogger<JobService>.Instance,
            new InlineValidator<CreateJobOfferRequest>(), new InlineValidator<UpdateJobStatusRequest>());

    private static (Profile Hirer, Profile Applicant, JobPosting Posting, JobApplication Application) CreateApplication()
    {
        var hirer = new Profile { Id = "hirer", UserId = "hirer-user", Email = "hirer@example.test", Username = "hirer", FirstName = "Test", LastName = "Hirer" };
        var applicant = new Profile { Id = "applicant", UserId = "applicant-user", Email = "applicant@example.test", Username = "applicant", FirstName = "Test", LastName = "Applicant" };
        var posting = new JobPosting { Id = "posting", AuthorId = hirer.Id, Author = hirer, Title = "Build a site", Content = "Description", Area = "Remote", Budget = 900m };
        var application = new JobApplication { Id = "application", JobPostingId = posting.Id, JobPosting = posting, ApplicantId = applicant.Id, Applicant = applicant, OfferedCost = 675m };
        return (hirer, applicant, posting, application);
    }

    private static Profile CreateProfile(string id) => new()
    {
        Id = id,
        UserId = $"{id}-user",
        Email = $"{id}@example.test",
        Username = id,
        FirstName = id,
        LastName = "Test"
    };

    private sealed class TestContextFactory(ExpertBridgeDbContext context) : IDbContextFactory<ExpertBridgeDbContext>
    {
        private readonly DbContextOptions<ExpertBridgeDbContext> _options =
            (DbContextOptions<ExpertBridgeDbContext>)context.GetService<IDbContextOptions>();

        public ExpertBridgeDbContext CreateDbContext() => new(_options);
    }
}

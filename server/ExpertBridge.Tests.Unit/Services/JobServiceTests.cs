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
        var service = new JobService(db, new NotificationFacade(publisher), NullLogger<JobService>.Instance,
            new InlineValidator<CreateJobOfferRequest>(), new InlineValidator<UpdateJobStatusRequest>());

        var firstResult = await service.AcceptApplicationAsync(hirer, application.Id);
        var retryResult = await service.AcceptApplicationAsync(hirer, application.Id);

        firstResult.ActualCost.ShouldBe((decimal)offeredCost);
        retryResult.ActualCost.ShouldBe((decimal)offeredCost);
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
        var offerResponse = await service.UpdateJobOfferStatusAsync(
            offer.Id, worker, new UpdateJobStatusRequest { Status = "accepted" });
        offerResponse.IsAccepted.ShouldBeTrue();
        offerResponse.IsDeclined.ShouldBeFalse();
        offer.IsAccepted.ShouldBeTrue();
        offer.IsDeclined.ShouldBeFalse();
        db.Jobs.Count().ShouldBe(1);
        ((PublishEndpointProxy)(object)publisher).PublishedMessages.Count.ShouldBe(1);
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
        var pendingApproval = await service.UpdateJobLifecycleStatusAsync(
            worker, job.Id, new UpdateJobStatusRequest { Status = "PendingClientApproval" });
        var completed = await service.UpdateJobLifecycleStatusAsync(
            hirer, job.Id, new UpdateJobStatusRequest { Status = "Completed" });
        var retry = await service.UpdateJobLifecycleStatusAsync(
            hirer, job.Id, new UpdateJobStatusRequest { Status = "Completed" });

        inProgress.Status.ShouldBe(JobStatusEnum.InProgress);
        pendingApproval.Status.ShouldBe(JobStatusEnum.PendingClientApproval);
        completed.Status.ShouldBe(JobStatusEnum.Completed);
        completed.IsCompleted.ShouldBeTrue();
        completed.EndedAt.ShouldNotBeNull();
        completed.IsPaid.ShouldBeFalse();
        retry.Id.ShouldBe(completed.Id);
        proxy.PublishedMessages.Count.ShouldBe(2);
        proxy.PublishedMessages.Last().ShouldBeOfType<SendNotificationsRequestMessage>()
            .Notifications.Single().RecipientId.ShouldBe(worker.Id);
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
        new(db, new NotificationFacade(publisher), NullLogger<JobService>.Instance,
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
}

using System.Reflection;
using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Messages;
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
    [InlineData(675, true)]
    [InlineData(1125, false)]
    public async Task AcceptApplicationAsync_UsesApplicantOfferedCost(int offeredCost, bool checkResponse)
    {
        using var db = InMemoryDbContextFixture.Create();
        var hirer = new Profile
        {
            Id = "hirer", UserId = "hirer-user", Email = "hirer@example.test", Username = "hirer",
            FirstName = "Test", LastName = "Hirer"
        };
        var applicant = new Profile
        {
            Id = "applicant", UserId = "applicant-user", Email = "applicant@example.test", Username = "applicant",
            FirstName = "Test", LastName = "Applicant"
        };
        var posting = new JobPosting
        {
            Id = "posting", AuthorId = hirer.Id, Author = hirer, Title = "Build a site",
            Content = "Description", Area = "Remote", Budget = 900m
        };
        var application = new JobApplication
        {
            Id = "application", JobPostingId = posting.Id, JobPosting = posting,
            ApplicantId = applicant.Id, Applicant = applicant, OfferedCost = offeredCost
        };
        db.Profiles.AddRange(hirer, applicant);
        db.JobPostings.Add(posting);
        db.JobApplications.Add(application);
        await db.SaveChangesAsync();

        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        var service = new JobService(db, new NotificationFacade(publisher), NullLogger<JobService>.Instance,
            new InlineValidator<CreateJobOfferRequest>(), new InlineValidator<UpdateJobStatusRequest>());

        var result = await service.AcceptApplicationAsync(hirer, application.Id);

        if (checkResponse)
        {
            result.ActualCost.ShouldBe((decimal)offeredCost);
        }
        else
        {
            db.ChangeTracker.Clear();
            db.Jobs.Single().ActualCost.ShouldBe((decimal)offeredCost);
        }
    }

    public class PublishEndpointProxy : DispatchProxy
    {
        public object? PublishedMessage { get; private set; }
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args)
        {
            if (targetMethod?.Name == "Publish") { PublishedMessage = args?.FirstOrDefault(); return Task.CompletedTask; }
            throw new NotSupportedException($"Unexpected publish endpoint call: {targetMethod?.Name}");
        }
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
}

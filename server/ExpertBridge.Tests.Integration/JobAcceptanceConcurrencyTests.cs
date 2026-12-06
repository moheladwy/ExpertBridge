using System.Reflection;
using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Contract.Requests.CreateJobOffer;
using ExpertBridge.Contract.Requests.UpdateJobStatus;
using ExpertBridge.Core.Entities.JobApplications;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using FluentValidation;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class JobAcceptanceConcurrencyTests(PostgresFixture database)
{
    [Fact]
    public async Task AcceptApplicationAsync_ConcurrentRequestsCreateOneJobAndReturnTheSameJob()
    {
        var fixture = await SeedApplicationAsync(database);

        var results = await Task.WhenAll(
            AcceptApplicationAsync(database, fixture.Hirer, fixture.ApplicationId),
            AcceptApplicationAsync(database, fixture.Hirer, fixture.ApplicationId));

        results[0].Id.ShouldBe(results[1].Id);
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.JobPostingId == fixture.PostingId)).ShouldBe(1);
        (await verify.JobApplications.Where(a => a.Id == fixture.ApplicationId).Select(a => a.JobId).SingleAsync())
            .ShouldBe(results[0].Id);
    }

    [Fact]
    public async Task AcceptOfferAsync_ConcurrentRequestsCreateOneJobAndReturnTheSameJob()
    {
        var fixture = await SeedOfferAsync(database);

        var results = await Task.WhenAll(
            AcceptOfferAsync(database, fixture.Worker, fixture.OfferId),
            AcceptOfferAsync(database, fixture.Worker, fixture.OfferId));

        results[0].Id.ShouldBe(results[1].Id);
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.AuthorId == fixture.HirerId)).ShouldBe(1);
        var offer = await verify.JobOffers.SingleAsync(o => o.Id == fixture.OfferId);
        offer.JobId.ShouldBe(results[0].Id);
        offer.IsAccepted.ShouldBeTrue();
        offer.IsDeclined.ShouldBeFalse();
    }

    private static async Task<(Profile Hirer, string PostingId, string ApplicationId)> SeedApplicationAsync(
        PostgresFixture database)
    {
        var suffix = Guid.NewGuid().ToString("N");
        var (hirer, hirerUser) = CreateProfile($"hirer-{suffix}");
        var (applicant, applicantUser) = CreateProfile($"applicant-{suffix}");
        var posting = new JobPosting
        {
            AuthorId = hirer.Id, Author = hirer, Title = "Build a site", Content = "Description",
            Area = "Remote", Budget = 900m
        };
        var application = new JobApplication
        {
            JobPostingId = posting.Id, JobPosting = posting, ApplicantId = applicant.Id,
            Applicant = applicant, OfferedCost = 675m
        };

        await using var db = database.CreateContext();
        db.Users.AddRange(hirerUser, applicantUser);
        db.Profiles.AddRange(hirer, applicant);
        db.JobPostings.Add(posting);
        db.JobApplications.Add(application);
        await db.SaveChangesAsync();
        return (hirer, posting.Id, application.Id);
    }

    private static async Task<(Profile Worker, string HirerId, string OfferId)> SeedOfferAsync(
        PostgresFixture database)
    {
        var suffix = Guid.NewGuid().ToString("N");
        var (hirer, hirerUser) = CreateProfile($"hirer-{suffix}");
        var (worker, workerUser) = CreateProfile($"worker-{suffix}");
        var offer = new JobOffer
        {
            Title = "Build a site", Description = "Description", Budget = 900m, Area = "Remote",
            AuthorId = hirer.Id, Author = hirer, WorkerId = worker.Id, Worker = worker
        };

        await using var db = database.CreateContext();
        db.Users.AddRange(hirerUser, workerUser);
        db.Profiles.AddRange(hirer, worker);
        db.JobOffers.Add(offer);
        await db.SaveChangesAsync();
        return (worker, hirer.Id, offer.Id);
    }

    private static async Task<JobResponse> AcceptApplicationAsync(
        PostgresFixture database, Profile hirer, string applicationId)
    {
        await using var db = database.CreateContext();
        return await CreateService(db).AcceptApplicationAsync(hirer, applicationId);
    }

    private static async Task<JobResponse> AcceptOfferAsync(
        PostgresFixture database, Profile worker, string offerId)
    {
        await using var db = database.CreateContext();
        return await CreateService(db).AcceptOfferAsync(worker, offerId);
    }

    private static JobService CreateService(ExpertBridgeDbContext db)
    {
        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        return new JobService(db, new NotificationFacade(publisher), NullLogger<JobService>.Instance,
            new InlineValidator<CreateJobOfferRequest>(), new InlineValidator<UpdateJobStatusRequest>());
    }

    private static (Profile Profile, User User) CreateProfile(string id)
    {
        var user = new User
        {
            Id = $"{id}-user", ProviderId = $"{id}-provider", Email = $"{id}@example.test", Username = id,
            FirstName = id, LastName = "Test"
        };
        var profile = new Profile
        {
            Id = id, UserId = user.Id, User = user, Email = user.Email, Username = id,
            FirstName = id, LastName = "Test"
        };
        return (profile, user);
    }

    public class PublishEndpointProxy : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod?.Name == "Publish"
                ? Task.CompletedTask
                : throw new NotSupportedException($"Unexpected publish endpoint call: {targetMethod?.Name}");
    }
}

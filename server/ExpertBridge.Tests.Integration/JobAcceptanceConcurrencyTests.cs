using System.Reflection;
using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Contract.Requests.CreateJobOffer;
using ExpertBridge.Contract.Requests.UpdateJobStatus;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.JobApplications;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Data.Interceptors;
using ExpertBridge.Notifications;
using FluentValidation;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Npgsql;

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

    [Fact]
    public async Task AcceptanceMigration_EnablesLifecycleForExistingAcceptedJobsOnly()
    {
        // Use a separate database in the local fixture so this test can seed the prior schema.
        var connection = new NpgsqlConnectionStringBuilder(database.ConnectionString)
        {
            Database = $"job_migration_{Guid.NewGuid():N}"
        };
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(connection.ConnectionString, o => o.UseVector()).Options;
        var (hirer, hirerUser) = CreateProfile("legacy-hirer");
        var (worker, workerUser) = CreateProfile("legacy-worker");
        var accepted = CreateLegacyJob("Legacy contract", DateTime.UtcNow);
        var offered = CreateLegacyJob("Unstarted offer", null);

        await using (var before = new ExpertBridgeDbContext(options))
        {
            await before.Database.MigrateAsync("20261203170000_AddProfileHistoryPaginationIndexes");
            before.Users.AddRange(hirerUser, workerUser);
            before.Profiles.AddRange(hirer, worker);
            before.Jobs.AddRange(accepted, offered);
            await before.SaveChangesAsync();
        }

        await using var after = new ExpertBridgeDbContext(options);
        await after.Database.MigrateAsync();
        var jobs = await after.Jobs.AsNoTracking().ToDictionaryAsync(j => j.Id);
        jobs[accepted.Id].Status.ShouldBe(JobStatusEnum.Accepted);
        jobs[accepted.Id].ActualCost.ShouldBe(625m);
        jobs[accepted.Id].IsPaid.ShouldBeFalse();
        jobs[offered.Id].Status.ShouldBe(JobStatusEnum.Offered);

        Job CreateLegacyJob(string title, DateTime? startedAt) => new()
        {
            Title = title, Description = "Description", ActualCost = 625m, Area = "Remote",
            AuthorId = hirer.Id, WorkerId = worker.Id, StartedAt = startedAt, Status = JobStatusEnum.Offered,
            Chat = new Chat { HirerId = hirer.Id, WorkerId = worker.Id }
        };
    }

    [Theory]
    [InlineData(false, JobStatusEnum.InProgress)]
    [InlineData(true, JobStatusEnum.Completed)]
    public async Task UpdateJobLifecycleStatusAsync_ResolvesStaleStartWithoutRegressingJob(
        bool completeBeforeStaleWrite, JobStatusEnum expectedStatus)
    {
        var fixture = await SeedOfferAsync(database);
        var job = await AcceptOfferAsync(database, fixture.Worker, fixture.OfferId);
        await using var winnerDb = database.CreateContext();
        var winner = CreateService(winnerDb);
        var start = new UpdateJobStatusRequest { Status = "InProgress" };

        await using var staleDb = CreateContextWithSaveAction(async () =>
        {
            await winner.UpdateJobLifecycleStatusAsync(fixture.Worker, job.Id, start);
            if (completeBeforeStaleWrite)
            {
                await winner.UpdateJobLifecycleStatusAsync(fixture.Worker, job.Id,
                    new UpdateJobStatusRequest { Status = "PendingClientApproval" });
                var hirer = await winnerDb.Profiles.SingleAsync(p => p.Id == fixture.HirerId);
                await winner.UpdateJobLifecycleStatusAsync(hirer, job.Id,
                    new UpdateJobStatusRequest { Status = "Completed" });
            }
        });

        var stale = CreateService(staleDb);
        var error = await Record.ExceptionAsync(() => stale.UpdateJobLifecycleStatusAsync(fixture.Worker, job.Id, start));

        await using var verify = database.CreateContext();
        var persisted = await verify.Jobs.SingleAsync(j => j.Id == job.Id);
        persisted.Status.ShouldBe(expectedStatus);
        persisted.IsCompleted.ShouldBe(completeBeforeStaleWrite);
        persisted.IsPaid.ShouldBeFalse();
        if (completeBeforeStaleWrite)
        {
            error.ShouldBeOfType<BadHttpRequestException>();
        }
        else
        {
            error.ShouldBeNull();
        }
    }

    private ExpertBridgeDbContext CreateContextWithSaveAction(Func<Task> action)
    {
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(database.ConnectionString, o => o.UseVector())
            .AddInterceptors(new SoftDeleteInterceptor(), new BeforeSaveInterceptor(action))
            .Options;
        return new ExpertBridgeDbContext(options);
    }

    private sealed class BeforeSaveInterceptor(Func<Task> action) : SaveChangesInterceptor
    {
        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(
            DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            await action();
            return result;
        }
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

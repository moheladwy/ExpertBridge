using Microsoft.EntityFrameworkCore.Infrastructure;
using System.Reflection;
using ExpertBridge.Api.Services;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Contract.Requests.CreateJobOffer;
using ExpertBridge.Contract.Requests.UpdateJobStatus;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.JobApplications;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.Notifications;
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
        var barrier = new AsyncSaveBarrier(2);

        var results = await Task.WhenAll(
            AcceptApplicationAsync(database, fixture.Hirer, fixture.ApplicationId, barrier),
            AcceptApplicationAsync(database, fixture.Hirer, fixture.ApplicationId, barrier));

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
        var barrier = new AsyncSaveBarrier(2);

        var results = await Task.WhenAll(
            AcceptOfferAsync(database, fixture.Worker, fixture.OfferId, barrier),
            AcceptOfferAsync(database, fixture.Worker, fixture.OfferId, barrier));

        results[0].Id.ShouldBe(results[1].Id);
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.AuthorId == fixture.HirerId)).ShouldBe(1);
        var offer = await verify.JobOffers.SingleAsync(o => o.Id == fixture.OfferId);
        offer.JobId.ShouldBe(results[0].Id);
        offer.IsAccepted.ShouldBeTrue();
        offer.IsDeclined.ShouldBeFalse();
    }

    [Fact]
    public async Task AcceptApplicationAsync_RetryAfterPostingSoftDeleteReturnsLinkedJob()
    {
        var fixture = await SeedApplicationAsync(database);
        var accepted = await AcceptApplicationAsync(database, fixture.Hirer, fixture.ApplicationId);
        await using (var db = database.CreateContext())
        {
            var posting = await db.JobPostings.SingleAsync(p => p.Id == fixture.PostingId);
            posting.IsDeleted = true;
            posting.DeletedAt = DateTime.UtcNow;
            await db.SaveChangesAsync();
        }

        var retry = await AcceptApplicationAsync(database, fixture.Hirer, fixture.ApplicationId);

        retry.Id.ShouldBe(accepted.Id);
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.JobPostingId == fixture.PostingId)).ShouldBe(1);
    }

    [Fact]
    public async Task AcceptApplicationAsync_DifferentApplicantsCanCreateDistinctJobsForOnePosting()
    {
        var first = await SeedApplicationAsync(database);
        var (applicant, applicantUser) = CreateProfile($"applicant-{Guid.NewGuid():N}");
        var secondApplication = new JobApplication
        {
            JobPostingId = first.PostingId, ApplicantId = applicant.Id, Applicant = applicant, OfferedCost = 700m
        };
        await using (var db = database.CreateContext())
        {
            db.Users.Add(applicantUser);
            db.Profiles.Add(applicant);
            db.JobApplications.Add(secondApplication);
            await db.SaveChangesAsync();
        }

        var firstJob = await AcceptApplicationAsync(database, first.Hirer, first.ApplicationId);
        var secondJob = await AcceptApplicationAsync(database, first.Hirer, secondApplication.Id);

        firstJob.Id.ShouldNotBe(secondJob.Id);
        firstJob.ActualCost.ShouldBe(675m);
        secondJob.ActualCost.ShouldBe(700m);
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.JobPostingId == first.PostingId)).ShouldBe(2);
    }

    [Fact]
    public async Task AcceptOfferAsync_ConcurrentWithdrawalReturnsMeaningfulConflict()
    {
        var fixture = await SeedOfferAsync(database);
        await using var hirerDb = database.CreateContext();
        var hirer = await hirerDb.Profiles.SingleAsync(p => p.Id == fixture.HirerId);
        await using var acceptDb = CreateContextWithSaveAction(async () =>
        {
            await CreateService(hirerDb).WithdrawOfferAsync(hirer, fixture.OfferId);
        });

        var error = await Record.ExceptionAsync(() =>
            CreateService(acceptDb).AcceptOfferAsync(fixture.Worker, fixture.OfferId));

        error.ShouldBeOfType<BadHttpRequestException>().Message.ShouldContain("offer changed");
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.AuthorId == fixture.HirerId)).ShouldBe(0);
    }

    [Fact]
    public async Task AcceptOfferAsync_LegacyAcceptedFlagDoesNotCreateAnotherJob()
    {
        var fixture = await SeedOfferAsync(database);
        await using (var db = database.CreateContext())
        {
            var offer = await db.JobOffers.SingleAsync(o => o.Id == fixture.OfferId);
            offer.IsAccepted = true;
            await db.SaveChangesAsync();
        }

        var error = await Record.ExceptionAsync(() => AcceptOfferAsync(database, fixture.Worker, fixture.OfferId));

        error.ShouldBeOfType<BadHttpRequestException>().Message.ShouldContain("already marked accepted");
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.AuthorId == fixture.HirerId)).ShouldBe(0);
    }

    [Fact]
    public async Task UpdateJobOfferStatusAsync_DeclineAfterAcceptanceReturnsMeaningfulConflict()
    {
        var fixture = await SeedOfferAsync(database);
        await using var acceptDb = database.CreateContext();
        var acceptService = CreateService(acceptDb);
        await using var declineDb = CreateContextWithSaveAction(async () =>
        {
            await acceptService.AcceptOfferAsync(fixture.Worker, fixture.OfferId);
        });

        var error = await Record.ExceptionAsync(() => CreateService(declineDb).UpdateJobOfferStatusAsync(
            fixture.OfferId, fixture.Worker, new UpdateJobStatusRequest { Status = "declined" }));

        error.ShouldBeOfType<BadHttpRequestException>().Message.ShouldContain("changed");
        await using var verify = database.CreateContext();
        (await verify.Jobs.CountAsync(j => j.AuthorId == fixture.HirerId)).ShouldBe(1);
        (await verify.JobOffers.SingleAsync(o => o.Id == fixture.OfferId)).IsAccepted.ShouldBeTrue();
    }

    [Fact]
    public async Task UpdateJobLifecycleStatusAsync_SetsStartTimeWhenWorkBeginsAndKeepsItOnRetry()
    {
        var fixture = await SeedOfferAsync(database);
        var accepted = await AcceptOfferAsync(database, fixture.Worker, fixture.OfferId);
        accepted.StartedAt.ShouldBeNull();
        await using var db = database.CreateContext();
        var service = CreateService(db);

        var started = await service.UpdateJobLifecycleStatusAsync(
            fixture.Worker, accepted.Id, new UpdateJobStatusRequest { Status = "InProgress" });
        var retried = await service.UpdateJobLifecycleStatusAsync(
            fixture.Worker, accepted.Id, new UpdateJobStatusRequest { Status = "InProgress" });

        started.StartedAt.ShouldNotBeNull();
        retried.StartedAt.ShouldBe(started.StartedAt);
        await using var verify = database.CreateContext();
        var stored = (await verify.Jobs.SingleAsync(j => j.Id == accepted.Id)).StartedAt;
        stored.ShouldNotBeNull();
        // PostgreSQL timestamps have microsecond precision, while DateTime has 100ns ticks.
        (stored.Value - started.StartedAt.Value).Duration().ShouldBeLessThan(TimeSpan.FromTicks(10));
    }

    [Fact]
    public async Task SubmitForApproval_MaximumLengthTitlePersistsStatusAndUnreadNotice()
    {
        var title = new string('x', GlobalEntitiesConstraints.MaxTitleLength - 2) + "🚀";
        var fixture = await SeedOfferAsync(database, title);
        var accepted = await AcceptOfferAsync(database, fixture.Worker, fixture.OfferId);
        await using var db = database.CreateContext();
        var service = CreateService(db);
        await service.UpdateJobLifecycleStatusAsync(fixture.Worker, accepted.Id,
            new UpdateJobStatusRequest { Status = "InProgress" });
        await service.UpdateJobLifecycleStatusAsync(fixture.Worker, accepted.Id,
            new UpdateJobStatusRequest { Status = "PendingClientApproval" });

        await using var verify = database.CreateContext();
        var job = await verify.Jobs.SingleAsync(j => j.Id == accepted.Id);
        job.Status.ShouldBe(JobStatusEnum.PendingClientApproval);
        job.Title.ShouldBe(title);
        var notices = await verify.Notifications.Where(n => n.RecipientId == fixture.HirerId
            && n.ActionUrl == $"/my-jobs/{job.Id}").ToListAsync();
        var start = Assert.Single(notices, n => n.Message.Contains("started your job:", StringComparison.Ordinal));
        start.SenderId.ShouldBe(fixture.Worker.Id);
        start.IsRead.ShouldBeFalse();
        start.Message.Length.ShouldBeLessThanOrEqualTo(Notification.MaxMessageLength);
        start.Message.ShouldEndWith("…");
        var notice = Assert.Single(notices, n => n.Message.Contains("submitted your job for approval", StringComparison.Ordinal));
        notices.Count.ShouldBe(2);
        notice.IsRead.ShouldBeFalse();
        notice.Message.ShouldContain("submitted your job for approval");
        notice.Message.Length.ShouldBeLessThanOrEqualTo(Notification.MaxMessageLength);
        notice.Message.ShouldEndWith("…");
    }

    [Fact]
    public async Task IncompleteSaveBarrier_FailsInsteadOfWaitingIndefinitely()
    {
        var barrier = new AsyncSaveBarrier(2, TimeSpan.FromMilliseconds(50));
        var wait = barrier.SignalAndWaitAsync();
        await Should.ThrowAsync<TimeoutException>(() => wait.WaitAsync(TimeSpan.FromSeconds(2)));
        wait.IsFaulted.ShouldBeTrue();
    }

    [Fact]
    public async Task AcceptApplicationAsync_DoesNotRoundPersistedLegacyOfferedCost()
    {
        var fixture = await SeedApplicationAsync(database);
        await using (var db = database.CreateContext())
        {
            var application = await db.JobApplications.SingleAsync(a => a.Id == fixture.ApplicationId);
            application.OfferedCost = 123.456m;
            await db.SaveChangesAsync();
        }

        var error = await Record.ExceptionAsync(() =>
            AcceptApplicationAsync(database, fixture.Hirer, fixture.ApplicationId));

        error.ShouldBeOfType<BadHttpRequestException>().Message.ShouldContain("without changing");
        await using var verify = database.CreateContext();
        (await verify.JobApplications.SingleAsync(a => a.Id == fixture.ApplicationId)).OfferedCost.ShouldBe(123.456m);
        (await verify.Jobs.CountAsync(j => j.JobPostingId == fixture.PostingId)).ShouldBe(0);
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
    [InlineData(JobStatusEnum.InProgress)]
    [InlineData(JobStatusEnum.PendingClientApproval)]
    [InlineData(JobStatusEnum.Completed)]
    public async Task UpdateJobLifecycleStatusAsync_ResolvesStaleStartWithoutRegressingJob(JobStatusEnum expectedStatus)
    {
        var fixture = await SeedOfferAsync(database);
        var job = await AcceptOfferAsync(database, fixture.Worker, fixture.OfferId);
        await using var winnerDb = database.CreateContext();
        var hub = new NotificationConsumerTestSupport.RecordingHub();
        var realtime = new RecipientRealtimePublisher(hub);
        var winner = CreateService(winnerDb, realtime);
        var start = new UpdateJobStatusRequest { Status = "InProgress" };
        JobResponse? winnerResult = null;

        await using var staleDb = CreateContextWithSaveAction(async () =>
        {
            winnerResult = await winner.UpdateJobLifecycleStatusAsync(fixture.Worker, job.Id, start);
            if (expectedStatus != JobStatusEnum.InProgress)
            {
                await winner.UpdateJobLifecycleStatusAsync(fixture.Worker, job.Id,
                    new UpdateJobStatusRequest { Status = "PendingClientApproval" });
                if (expectedStatus == JobStatusEnum.Completed)
                {
                    var hirer = await winnerDb.Profiles.SingleAsync(p => p.Id == fixture.HirerId);
                    await winner.UpdateJobLifecycleStatusAsync(hirer, job.Id,
                        new UpdateJobStatusRequest { Status = "Completed" });
                }
            }
        });

        var stale = CreateService(staleDb, realtime);
        JobResponse? loserResult = null;
        var error = await Record.ExceptionAsync(async () =>
            loserResult = await stale.UpdateJobLifecycleStatusAsync(fixture.Worker, job.Id, start));

        await using var verify = database.CreateContext();
        var persisted = await verify.Jobs.SingleAsync(j => j.Id == job.Id);
        persisted.Status.ShouldBe(expectedStatus);
        persisted.IsCompleted.ShouldBe(expectedStatus == JobStatusEnum.Completed);
        persisted.IsPaid.ShouldBeFalse();
        if (expectedStatus != JobStatusEnum.InProgress)
        {
            error.ShouldBeOfType<BadHttpRequestException>();
        }
        else
        {
            error.ShouldBeNull();
            loserResult!.StartedAt.ShouldBe(winnerResult!.StartedAt);
        }
        var notices = await verify.Notifications.Where(n => n.RecipientId == fixture.HirerId).ToListAsync();
        var startNotice = Assert.Single(notices, n => n.Message.Contains("started your job:", StringComparison.Ordinal));
        notices.Count.ShouldBe(expectedStatus == JobStatusEnum.InProgress ? 1 : 2);
        var sent = Assert.Single(hub.Attempts, n => n.Notice.Id == startNotice.Id);
        sent.Group.ShouldBe(fixture.HirerId);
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
        PostgresFixture database, string title = "Build a site")
    {
        var suffix = Guid.NewGuid().ToString("N");
        var (hirer, hirerUser) = CreateProfile($"hirer-{suffix}");
        var (worker, workerUser) = CreateProfile($"worker-{suffix}");
        var offer = new JobOffer
        {
            Title = title, Description = "Description", Budget = 900m, Area = "Remote",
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
        PostgresFixture database, Profile hirer, string applicationId, AsyncSaveBarrier? barrier = null)
    {
        await using var db = barrier is null
            ? database.CreateContext()
            : CreateContextWithSaveBarrier(database, barrier);
        return await CreateService(db).AcceptApplicationAsync(hirer, applicationId);
    }

    private static async Task<JobResponse> AcceptOfferAsync(
        PostgresFixture database, Profile worker, string offerId, AsyncSaveBarrier? barrier = null)
    {
        await using var db = barrier is null
            ? database.CreateContext()
            : CreateContextWithSaveBarrier(database, barrier);
        return await CreateService(db).AcceptOfferAsync(worker, offerId);
    }

    private static ExpertBridgeDbContext CreateContextWithSaveBarrier(PostgresFixture database, AsyncSaveBarrier barrier)
    {
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(database.ConnectionString, o => o.UseVector())
            .AddInterceptors(new SoftDeleteInterceptor(), new BeforeSaveInterceptor(barrier.SignalAndWaitAsync))
            .Options;
        return new ExpertBridgeDbContext(options);
    }

    private static JobService CreateService(ExpertBridgeDbContext db, RecipientRealtimePublisher? realtime = null)
    {
        var publisher = DispatchProxy.Create<IPublishEndpoint, PublishEndpointProxy>();
        return new JobService(db, new TestContextFactory(db), new NotificationFacade(publisher), NullLogger<JobService>.Instance,
            new InlineValidator<CreateJobOfferRequest>(), new InlineValidator<UpdateJobStatusRequest>(), realtime);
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

    private sealed class AsyncSaveBarrier(int participants, TimeSpan? waitTimeout = null)
    {
        private readonly TaskCompletionSource _released = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private int _arrivals;

        public async Task SignalAndWaitAsync()
        {
            if (Interlocked.Increment(ref _arrivals) == participants)
            {
                _released.TrySetResult();
            }

            await _released.Task.WaitAsync(waitTimeout ?? TimeSpan.FromSeconds(15));
        }
    }

    public class PublishEndpointProxy : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod?.Name == "Publish"
                ? Task.CompletedTask
                : throw new NotSupportedException($"Unexpected publish endpoint call: {targetMethod?.Name}");
    }

    private sealed class TestContextFactory(ExpertBridgeDbContext context) : IDbContextFactory<ExpertBridgeDbContext>
    {
        private readonly DbContextOptions<ExpertBridgeDbContext> _options =
            (DbContextOptions<ExpertBridgeDbContext>)context.GetService<IDbContextOptions>();

        public ExpertBridgeDbContext CreateDbContext() => new(_options);
    }
}

using System.Net;
using System.Net.Http.Json;
using System.Reflection;
using System.Text.Json;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.JobApplications;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using Microsoft.AspNetCore.TestHost;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using static ExpertBridge.Tests.Integration.JobLifecycleTestProbes;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class JobApplicationRejectionTests(PostgresFixture database)
{
    [Fact]
    public async Task OwnerRejectsAndReplays_WithOnePrivateInboxNoticeAndNoStoreList()
    {
        var row = await SeedAsync(database);
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var worker = Client(api.GetTestClient(), row.Worker);
        var list = $"/api/jobpostings/{row.Posting.Id}/applications";
        var pending = (await owner.GetFromJsonAsync<JsonElement>(list))[0];
        pending.GetProperty("status").GetString().ShouldBe("Pending");
        using var first = await owner.PatchAsync(Route(row.Application.Id), null);
        first.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        first.Headers.CacheControl!.NoStore.ShouldBeTrue();
        using var replay = await owner.PatchAsync(Route(row.Application.Id), null);
        replay.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        using var rejectToHire = await owner.PatchAsync(Route(row.Application.Id, "accept"), null);
        rejectToHire.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await rejectToHire.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString()
            .ShouldBe("application_rejected");
        using var listed = await owner.GetAsync(list);
        listed.StatusCode.ShouldBe(HttpStatusCode.OK);
        listed.Headers.CacheControl!.NoStore.ShouldBeTrue();
        var terminal = (await listed.Content.ReadFromJsonAsync<JsonElement>())[0];
        terminal.GetProperty("status").GetString().ShouldBe("Rejected");
        terminal.GetProperty("jobId").ValueKind.ShouldBe(JsonValueKind.Null);
        await using var verify = database.CreateContext();
        var notice = await verify.Notifications.SingleAsync(n => n.RecipientId == row.Worker.Id);
        notice.SenderId.ShouldBe(row.Owner.Id);
        notice.Message.ShouldBe($"Hirer declined your application for: {row.Posting.Title}");
        notice.ActionUrl.ShouldBe($"/job/{row.Posting.Id}");
        notice.IconUrl.ShouldBeNull();
        notice.IsRead.ShouldBeFalse();
        (await verify.Notifications.CountAsync(n => n.SenderId == row.Owner.Id)).ShouldBe(1);
        (await worker.GetStringAsync("/api/notifications")).ShouldContain(notice.Id);
        (await owner.GetStringAsync("/api/notifications")).ShouldNotContain(notice.Id);
        var posting = await worker.GetFromJsonAsync<JsonElement>($"/api/jobpostings/{row.Posting.Id}");
        posting.GetProperty("isAppliedFor").GetBoolean().ShouldBeTrue();
        var update = new { jobPostingId = row.Posting.Id, offeredCost = 675m, coverLetter = "Another application" };
        using var duplicate = await worker.PostAsJsonAsync($"/api/jobpostings/{row.Posting.Id}/apply", update);
        duplicate.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await duplicate.Content.ReadAsStringAsync()).ShouldContain("already applied");
        var secondPosting = new JobPosting { AuthorId = row.Owner.Id, Title = "Other job", Content = "Description", Area = "Remote", Budget = 900m };
        verify.JobPostings.Add(secondPosting);
        await verify.SaveChangesAsync();
        using var otherApplication = await worker.PostAsJsonAsync($"/api/jobpostings/{secondPosting.Id}/apply", update with { jobPostingId = secondPosting.Id });
        otherApplication.StatusCode.ShouldBe(HttpStatusCode.OK);
    }

    [Fact]
    public async Task RejectedAtIsWrittenAtPostgreSqlMicrosecondPrecision()
    {
        var capture = new CaptureRejectedAt();
        await using var api = await JobLifecycleApi.StartAsync(database, capture);
        var rows = new List<JobApplication>();
        for (var attempt = 0; attempt < 3; attempt++)
        {
            var row = await SeedAsync(database);
            using var owner = Client(api.GetTestClient(), row.Owner);
            using var rejected = await owner.PatchAsync(Route(row.Application.Id), null);
            rejected.StatusCode.ShouldBe(HttpStatusCode.NoContent);
            rows.Add(row.Application);
        }

        // Like StartedAt, the tracked value must equal what PostgreSQL stores (timestamptz keeps microseconds).
        capture.Values.Count.ShouldBe(3);
        capture.Values.ShouldAllBe(value => value.Ticks % TimeSpan.TicksPerMicrosecond == 0);
        await using var db = database.CreateContext();
        var ids = rows.Select(r => r.Id).ToArray();
        (await db.JobApplications.Where(a => ids.Contains(a.Id)).Select(a => a.RejectedAt!.Value).ToListAsync())
            .ShouldBe(capture.Values, ignoreOrder: true);
    }

    [Fact]
    public async Task RejectionSchema_InstallsValidatedCheck()
    {
        await using var db = database.CreateContext();
        (await db.Database.SqlQuery<bool>($"""
            SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public."JobApplications"'::regclass
                AND conname = 'CK_JobApplications_RejectionRequiresNoJob' AND convalidated) AS "Value"
            """).SingleAsync()).ShouldBeTrue();
    }

    [Fact]
    public async Task UnownedMissingAndHiddenTargetsHaveTheSameNotFoundResponse()
    {
        var row = await SeedAsync(database);
        var self = await SeedAsync(database, self: true);
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var anonymous = api.GetTestClient();
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var worker = Client(api.GetTestClient(), row.Worker);
        using var unverified = Client(api.GetTestClient(), row.Owner);
        unverified.DefaultRequestHeaders.Add("X-Test-Unverified", "1");
        using var challenge = await anonymous.PatchAsync(Route(row.Application.Id), null);
        challenge.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        using var deniedEmail = await unverified.PatchAsync(Route(row.Application.Id), null);
        deniedEmail.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        using var missing = await owner.PatchAsync(Route("missing"), null);
        using var unauthorized = await worker.PatchAsync(Route(row.Application.Id), null);
        missing.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        unauthorized.StatusCode.ShouldBe(missing.StatusCode);
        var generic = await missing.Content.ReadAsStringAsync();
        (await unauthorized.Content.ReadAsStringAsync()).ShouldBe(generic);
        await using var db = database.CreateContext();
        await db.JobApplications.Where(a => a.Id == row.Application.Id)
            .ExecuteUpdateAsync(set => set.SetProperty(a => a.IsDeleted, true));
        using var hidden = await owner.PatchAsync(Route(row.Application.Id), null);
        hidden.StatusCode.ShouldBe(missing.StatusCode);
        (await hidden.Content.ReadAsStringAsync()).ShouldBe(generic);
        using var selfOwner = Client(api.GetTestClient(), self.Owner);
        using var selfRejected = await selfOwner.PatchAsync(Route(self.Application.Id), null);
        selfRejected.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        (await db.Notifications.CountAsync(n => n.RecipientId == self.Owner.Id || n.RecipientId == row.Worker.Id)).ShouldBe(0);
    }

    [Fact]
    public async Task HiredApplicationUsesItsLinkEvenWhenJobIsHiddenAndCannotBeRejected()
    {
        var row = await SeedAsync(database);
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var hired = await owner.PatchAsync(Route(row.Application.Id, "accept"), null);
        hired.StatusCode.ShouldBe(HttpStatusCode.OK);
        var jobId = (await hired.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString();
        var visible = (await owner.GetFromJsonAsync<JsonElement>($"/api/jobpostings/{row.Posting.Id}/applications"))[0];
        visible.GetProperty("jobAvailable").GetBoolean().ShouldBeTrue();
        await using var db = database.CreateContext();
        await db.Jobs.Where(j => j.Id == jobId).ExecuteUpdateAsync(set => set.SetProperty(j => j.IsDeleted, true));
        using var rejection = await owner.PatchAsync(Route(row.Application.Id), null);
        await AssertConflictAsync(rejection, "application_already_hired");
        using var invisibleReplay = await owner.PatchAsync(Route(row.Application.Id, "accept"), null);
        invisibleReplay.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        var listed = (await owner.GetFromJsonAsync<JsonElement>($"/api/jobpostings/{row.Posting.Id}/applications"))[0];
        listed.GetProperty("status").GetString().ShouldBe("Hired");
        listed.GetProperty("jobId").GetString().ShouldBe(jobId);
        listed.GetProperty("jobAvailable").GetBoolean().ShouldBeFalse("the hidden job's details route returns 404");
        var checkedByDb = await Assert.ThrowsAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
            UPDATE public."JobApplications" SET "RejectedAt" = now() WHERE "Id" = {row.Application.Id}
            """));
        checkedByDb.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        checkedByDb.ConstraintName.ShouldBe("CK_JobApplications_RejectionRequiresNoJob");
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task AmbiguousUnlinkedLegacyHireBlocksBothOperations(bool scopedToPosting, bool hasStartedAt)
    {
        var row = await SeedAsync(database);
        await using var db = database.CreateContext();
        var legacy = LegacyJob(row.Owner.Id, row.Worker.Id, scopedToPosting ? row.Posting.Id : null,
            row.Application.CreatedAt!.Value.AddMinutes(1));
        legacy.StartedAt = hasStartedAt ? DateTime.UtcNow : null;
        db.Jobs.Add(legacy);
        await db.SaveChangesAsync();
        await db.Jobs.IgnoreQueryFilters().Where(j => j.Id == legacy.Id)
            .ExecuteUpdateAsync(set => set.SetProperty(j => j.CreatedAt, row.Application.CreatedAt!.Value.AddMinutes(1)));
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var owner = Client(api.GetTestClient(), row.Owner);
        foreach (var action in new[] { "reject", "accept" })
        {
            using var response = await owner.PatchAsync(Route(row.Application.Id, action), null);
            await AssertConflictAsync(response, "application_hire_unverified");
        }
        var stored = await db.JobApplications.AsNoTracking().SingleAsync(a => a.Id == row.Application.Id);
        stored.RejectedAt.ShouldBeNull();
        stored.JobId.ShouldBeNull();
        (await db.Jobs.IgnoreQueryFilters().CountAsync(j => j.AuthorId == row.Owner.Id)).ShouldBe(1);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(0);
    }

    [Theory]
    [InlineData(false, "reject")]
    [InlineData(true, "accept")]
    public async Task OlderJobAndHiddenOtherSourceDoNotMakeThisApplicationAmbiguous(bool linked, string action)
    {
        var row = await SeedAsync(database);
        await using var db = database.CreateContext();
        var created = row.Application.CreatedAt!.Value.AddMinutes(linked ? 1 : -1);
        var legacy = LegacyJob(row.Owner.Id, row.Worker.Id, null, created);
        db.Jobs.Add(legacy);
        if (linked)
        {
            db.JobOffers.Add(new JobOffer
            {
                AuthorId = row.Owner.Id, WorkerId = row.Worker.Id, Title = legacy.Title, Description = legacy.Description,
                Area = legacy.Area, Budget = legacy.ActualCost, Job = legacy, JobId = legacy.Id, IsDeleted = true, IsAccepted = true
            });
        }
        await db.SaveChangesAsync();
        await db.Jobs.IgnoreQueryFilters().Where(j => j.Id == legacy.Id)
            .ExecuteUpdateAsync(set => set.SetProperty(j => j.CreatedAt, created));
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var result = await owner.PatchAsync(Route(row.Application.Id, action), null);
        result.StatusCode.ShouldBe(action == "accept" ? HttpStatusCode.OK : HttpStatusCode.NoContent);
    }

    [Theory]
    [InlineData("reject", "accept")]
    [InlineData("accept", "reject")]
    [InlineData("reject", "reject")]
    public async Task ConcurrentDecisionsReturnTheCommittedResultAndOnlyFanOutForTheWinner(string winner, string loser)
    {
        var row = await SeedAsync(database);
        var hub = new NotificationConsumerTestSupport.RecordingHub();
        var publisher = new RecipientRealtimePublisher(hub);
        var gate = new SaveGate(db => db.ChangeTracker.Entries<JobApplication>().Any(a => a.Entity.Id == row.Application.Id));
        await using var paused = await JobLifecycleApi.StartAsync(database, gate, publisher);
        await using var active = await JobLifecycleApi.StartAsync(database, realtime: publisher);
        using var loserClient = Client(paused.GetTestClient(), row.Owner);
        using var winnerClient = Client(active.GetTestClient(), row.Owner);
        var competing = loserClient.PatchAsync(Route(row.Application.Id, loser), null);
        HttpResponseMessage first;
        try
        {
            await gate.Entered;
            first = await winnerClient.PatchAsync(Route(row.Application.Id, winner), null);
        }
        finally { gate.Release(); }
        using var winnerResult = first;
        using var loserResult = await competing;
        var rejected = winner == "reject";
        winnerResult.StatusCode.ShouldBe(rejected ? HttpStatusCode.NoContent : HttpStatusCode.OK);
        if (winner == loser) loserResult.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        else await AssertConflictAsync(loserResult, rejected ? "application_rejected" : "application_already_hired");

        await using var db = database.CreateContext();
        var application = await db.JobApplications.SingleAsync(a => a.Id == row.Application.Id);
        (application.RejectedAt is not null).ShouldBe(rejected);
        (application.JobId is not null).ShouldBe(!rejected);
        (await db.Jobs.CountAsync(j => j.JobPostingId == row.Posting.Id)).ShouldBe(rejected ? 0 : 1);
        (await db.Chats.CountAsync(c => c.HirerId == row.Owner.Id)).ShouldBe(rejected ? 0 : 1);
        var notices = await db.Notifications.Where(n => n.RecipientId == row.Worker.Id).ToListAsync();
        if (rejected)
        {
            var sent = Assert.Single(hub.Attempts);
            sent.Group.ShouldBe(row.Worker.Id);
            sent.Notice.Id.ShouldBe(Assert.Single(notices).Id);
        }
        else
        {
            notices.ShouldBeEmpty();
            hub.Attempts.ShouldBeEmpty();
        }
    }

    [Theory]
    [InlineData("reject", false)]
    [InlineData("reject", true)]
    [InlineData("accept", false)]
    [InlineData("accept", true)]
    public async Task PostingHideSerializesWithNewDecisions(string action, bool hideWins)
    {
        var row = await SeedAsync(database);
        var databaseApp = $"posting-hide-{Guid.NewGuid():N}";
        var gate = new SaveGate(db => db.ChangeTracker.Entries<JobApplication>().Any(a => a.Entity.Id == row.Application.Id));
        await using var api = await JobLifecycleApi.StartAsync(database, hideWins ? null : gate,
            applicationName: hideWins ? databaseApp : null);
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var unrelated = Client(api.GetTestClient(), row.Worker);
        var connection = new NpgsqlConnectionStringBuilder(database.ConnectionString) { ApplicationName = databaseApp };
        await using var hiding = new ExpertBridgeDbContext(
            new DbContextOptionsBuilder<ExpertBridgeDbContext>()
                .UseNpgsql(connection.ConnectionString, pg => pg.UseVector()).Options);
        async Task HideAsync() => (await hiding.Database.ExecuteSqlAsync($"""
            UPDATE public."JobPostings" SET "IsDeleted" = true, "DeletedAt" = now() WHERE "Id" = {row.Posting.Id}
            """)).ShouldBe(1);

        Task<HttpResponseMessage> deciding;
        if (hideWins)
        {
            await using var transaction = await hiding.Database.BeginTransactionAsync();
            await HideAsync();
            deciding = owner.PatchAsync(Route(row.Application.Id, action), null);
            await WaitForLockAsync(database, databaseApp, deciding, "%FOR SHARE%");
            await transaction.CommitAsync();
        }
        else
        {
            deciding = owner.PatchAsync(Route(row.Application.Id, action), null);
            Task? hide = null;
            try
            {
                await gate.Entered;
                hide = HideAsync();
                await WaitForLockAsync(database, databaseApp, hide, "%UPDATE%JobPostings%");
            }
            finally { gate.Release(); }
            await hide;
        }
        using var result = await deciding;
        result.StatusCode.ShouldBe(hideWins ? HttpStatusCode.NotFound : action == "accept" ? HttpStatusCode.OK : HttpStatusCode.NoContent);
        await using var db = database.CreateContext();
        var application = await db.JobApplications.SingleAsync(a => a.Id == row.Application.Id);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(!hideWins && action == "reject" ? 1 : 0);
        (application.RejectedAt is not null).ShouldBe(!hideWins && action == "reject");
        using var replay = await owner.PatchAsync(Route(row.Application.Id, action), null);
        replay.StatusCode.ShouldBe(!hideWins && action == "accept" ? HttpStatusCode.OK : HttpStatusCode.NotFound);
        using var wrongActor = await unrelated.PatchAsync(Route(row.Application.Id, action), null);
        wrongActor.StatusCode.ShouldBe(HttpStatusCode.NotFound);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RejectionDoesNotPublishAfterRollbackOrAmbiguousCommit(bool ambiguousCommit)
    {
        var row = await SeedAsync(database, title: new string('x', 254) + "🚀", ownerName: new string('n', 256));
        var retry = new FailAfterCommit();
        var hub = new NotificationConsumerTestSupport.RecordingHub();
        await using var api = await JobLifecycleApi.StartAsync(database, ambiguousCommit ? retry : new FailNoticeInsert(),
            new RecipientRealtimePublisher(hub));
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var result = await owner.PatchAsync(Route(row.Application.Id), null);
        result.StatusCode.ShouldBe(ambiguousCommit ? HttpStatusCode.NoContent : HttpStatusCode.BadRequest);
        await using var db = database.CreateContext();
        var application = await db.JobApplications.SingleAsync(a => a.Id == row.Application.Id);
        (application.RejectedAt is not null).ShouldBe(ambiguousCommit);
        var notices = await db.Notifications.Where(n => n.RecipientId == row.Worker.Id).ToListAsync();
        if (ambiguousCommit)
        {
            var notice = Assert.Single(notices);
            notice.Message.ShouldEndWith("…");
            notice.Message.Length.ShouldBeLessThanOrEqualTo(Notification.MaxMessageLength);
            retry.Commits.ShouldBe(2);
        }
        else notices.ShouldBeEmpty();
        hub.Attempts.ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task HireAfterAmbiguousCommitReplaysTheCommittedJobWithoutAnotherJobOrPublish(bool ambiguousCommit)
    {
        var row = await SeedAsync(database);
        var retry = new FailAfterCommit();
        var publisher = DispatchProxy.Create<IPublishEndpoint, RecordingPublishEndpoint>();
        await using var api = await JobLifecycleApi.StartAsync(database, ambiguousCommit ? retry : null, publisher: publisher);
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var hired = await owner.PatchAsync(Route(row.Application.Id, "accept"), null);
        hired.StatusCode.ShouldBe(HttpStatusCode.OK);
        var jobId = (await hired.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString();
        await using var db = database.CreateContext();
        (await db.JobApplications.SingleAsync(a => a.Id == row.Application.Id)).JobId.ShouldBe(jobId);
        (await db.Jobs.IgnoreQueryFilters().Where(j => j.AuthorId == row.Owner.Id).Select(j => j.Id).ToListAsync())
            .ShouldBe([jobId!]);
        (await db.Chats.IgnoreQueryFilters().CountAsync(c => c.HirerId == row.Owner.Id)).ShouldBe(1);
        // Only the attempt that observes its own commit publishes; a provider retry is a terminal replay.
        ((RecordingPublishEndpoint)(object)publisher).Published.Count.ShouldBe(ambiguousCommit ? 0 : 1);
        if (ambiguousCommit) retry.Commits.ShouldBe(2);
    }

    private sealed class CaptureRejectedAt : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
    {
        public System.Collections.Concurrent.ConcurrentQueue<DateTime> Values { get; } = new();

        public override ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
            Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
            Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            foreach (var entry in eventData.Context!.ChangeTracker.Entries<JobApplication>())
            {
                if (entry.Property(a => a.RejectedAt).IsModified && entry.Entity.RejectedAt is { } rejectedAt)
                {
                    Values.Enqueue(rejectedAt);
                }
            }
            return base.SavingChangesAsync(eventData, result, cancellationToken);
        }
    }

    private static async Task AssertConflictAsync(HttpResponseMessage response, string code)
    {
        response.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString().ShouldBe(code);
    }

    private static Job LegacyJob(string hirerId, string workerId, string? postingId, DateTime createdAt) => new()
    {
        Title = "Older copy", Description = "Different copy", ActualCost = 101m, Area = "Remote", AuthorId = hirerId,
        WorkerId = workerId, JobPostingId = postingId, CreatedAt = createdAt, Status = JobStatusEnum.Accepted,
        IsDeleted = true, Chat = new Chat { HirerId = hirerId, WorkerId = workerId }
    };

    internal static HttpClient Client(HttpClient client, Profile actor)
    {
        client.DefaultRequestHeaders.Add("X-Test-Email", actor.Email);
        client.DefaultRequestHeaders.Add("Authorization", "Bearer fixture");
        return client;
    }

    internal static string Route(string applicationId, string action = "reject") => $"/api/jobs/applications/{applicationId}/{action}";

    internal static async Task<(Profile Owner, Profile Worker, JobPosting Posting, JobApplication Application)> SeedAsync(
        PostgresFixture database, bool self = false, string title = "Build a site", string ownerName = "Hirer")
    {
        await using var db = database.CreateContext();
        var owner = CreateProfile(ownerName);
        var worker = self ? owner : CreateProfile("Worker");
        var posting = new JobPosting { Author = owner, AuthorId = owner.Id, Title = title, Content = "Description", Area = "Remote", Budget = 900m };
        var application = new JobApplication { JobPosting = posting, JobPostingId = posting.Id, Applicant = worker, ApplicantId = worker.Id, OfferedCost = 675m, CoverLetter = "Private cover letter" };
        db.Add(application);
        await db.SaveChangesAsync();
        return (owner, worker, posting, application);
    }

    internal static Profile CreateProfile(string firstName)
    {
        var id = $"job-{Guid.NewGuid():N}";
        var user = new User { ProviderId = id, Email = $"{id}@example.test", Username = id, FirstName = firstName, LastName = "Test" };
        return new Profile { User = user, UserId = user.Id, Email = user.Email, Username = id, FirstName = firstName, LastName = "Test" };
    }
}

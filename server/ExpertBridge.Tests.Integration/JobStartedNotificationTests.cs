using System.Net;
using System.Net.Http.Json;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Notifications;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using static ExpertBridge.Tests.Integration.JobApplicationRejectionTests;
using static ExpertBridge.Tests.Integration.JobLifecycleTestProbes;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class JobStartedNotificationTests(PostgresFixture database)
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task StartAndNoticeShareATransactionEvenWhenSaveOrCommitResultFails(bool ambiguousCommit)
    {
        var row = await SeedJobAsync();
        var retry = new FailAfterCommit();
        var hub = new NotificationConsumerTestSupport.RecordingHub();
        await using var api = await JobLifecycleApi.StartAsync(database, ambiguousCommit ? retry : new FailNoticeInsert(),
            new RecipientRealtimePublisher(hub));
        using var worker = Client(api.GetTestClient(), row.Worker);
        using var result = await StartAsync(worker, row.Job.Id);
        result.StatusCode.ShouldBe(ambiguousCommit ? HttpStatusCode.OK : HttpStatusCode.BadRequest);
        await using var db = database.CreateContext();
        var stored = await db.Jobs.SingleAsync(j => j.Id == row.Job.Id);
        stored.Status.ShouldBe(ambiguousCommit ? JobStatusEnum.InProgress : JobStatusEnum.Accepted);
        (stored.StartedAt is not null).ShouldBe(ambiguousCommit);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Owner.Id)).ShouldBe(ambiguousCommit ? 1 : 0);
        hub.Attempts.ShouldBeEmpty();
        if (ambiguousCommit) retry.Commits.ShouldBe(2);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task OnlyTheWorkerCanStartAndTheHirerCanReadTheNoticeDespiteFanoutFailure(bool self)
    {
        var row = await SeedJobAsync(self);
        var third = CreateProfile("Third");
        await using var db = database.CreateContext();
        db.Add(third);
        await db.SaveChangesAsync();
        var hub = new NotificationConsumerTestSupport.RecordingHub((_, _) => throw new InvalidOperationException("Backplane unavailable."));
        await using var api = await JobLifecycleApi.StartAsync(database, realtime: new RecipientRealtimePublisher(hub));
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var worker = Client(api.GetTestClient(), row.Worker);
        using var unrelated = Client(api.GetTestClient(), third);
        if (!self)
        {
            using var forbidden = await StartAsync(owner, row.Job.Id);
            forbidden.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        }
        using var notFound = await StartAsync(unrelated, row.Job.Id);
        notFound.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var started = await StartAsync(worker, row.Job.Id);
        using var replay = await StartAsync(worker, row.Job.Id);
        replay.StatusCode.ShouldBe(HttpStatusCode.OK);
        started.StatusCode.ShouldBe(HttpStatusCode.OK);
        var notices = await db.Notifications.Where(n => n.RecipientId == row.Owner.Id).ToListAsync();
        if (self)
        {
            notices.ShouldBeEmpty();
            hub.Attempts.ShouldBeEmpty();
            return;
        }
        var notice = Assert.Single(notices);
        notice.Message.ShouldBe($"Worker started your job: {row.Job.Title}");
        notice.ActionUrl.ShouldBe($"/my-jobs/{row.Job.Id}");
        (await owner.GetStringAsync("/api/notifications")).ShouldContain(notice.Id);
        (await worker.GetStringAsync("/api/notifications")).ShouldNotContain(notice.Id);
        (await unrelated.GetStringAsync("/api/notifications")).ShouldNotContain(notice.Id);
        var send = Assert.Single(hub.Attempts);
        send.Group.ShouldBe(row.Owner.Id);
        send.Notice.Id.ShouldBe(notice.Id);
    }

    [Fact]
    public async Task StartingAJobThatWasHiddenAfterLoadDoesNotChangeItOrSendANotice()
    {
        var row = await SeedJobAsync();
        var gate = new SaveGate(db => db.ChangeTracker.Entries<Job>().Any(j => j.Entity.Id == row.Job.Id));
        await using var api = await JobLifecycleApi.StartAsync(database, gate);
        using var worker = Client(api.GetTestClient(), row.Worker);
        var starting = StartAsync(worker, row.Job.Id);
        try
        {
            await gate.Entered;
            await using var hiding = database.CreateContext();
            var job = await hiding.Jobs.SingleAsync(j => j.Id == row.Job.Id);
            job.IsDeleted = true;
            job.DeletedAt = DateTime.UtcNow;
            await hiding.SaveChangesAsync();
        }
        finally { gate.Release(); }
        using var response = await starting;
        response.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        await using var verify = database.CreateContext();
        var stored = await verify.Jobs.IgnoreQueryFilters().SingleAsync(j => j.Id == row.Job.Id);
        stored.Status.ShouldBe(JobStatusEnum.Accepted);
        stored.StartedAt.ShouldBeNull();
        (await verify.Notifications.CountAsync(n => n.RecipientId == row.Owner.Id)).ShouldBe(0);
    }

    private async Task<(Profile Owner, Profile Worker, Job Job)> SeedJobAsync(bool self = false)
    {
        var owner = CreateProfile("Hirer");
        var worker = self ? owner : CreateProfile("Worker");
        var job = new Job
        {
            Title = "Build a site", Description = "Description", ActualCost = 675m, Area = "Remote",
            Author = owner, AuthorId = owner.Id, Worker = worker, WorkerId = worker.Id, Status = JobStatusEnum.Accepted,
            Chat = new Chat { HirerId = owner.Id, WorkerId = worker.Id }
        };
        await using var db = database.CreateContext();
        db.Jobs.Add(job);
        await db.SaveChangesAsync();
        return (owner, worker, job);
    }

    private static Task<HttpResponseMessage> StartAsync(HttpClient client, string jobId) =>
        client.PatchAsJsonAsync($"/api/jobs/{jobId}/status", new { status = "InProgress" });
}

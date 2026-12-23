using System.Net;
using System.Net.Http.Json;
using System.Reflection;
using ExpertBridge.Core.Entities.Chats;
using ExpertBridge.Core.Entities.JobOffers;
using ExpertBridge.Core.Entities.Jobs;
using ExpertBridge.Core.Entities.JobStatuses;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Notifications;
using MassTransit;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using static ExpertBridge.Tests.Integration.JobApplicationRejectionTests;
using static ExpertBridge.Tests.Integration.JobLifecycleTestProbes;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class JobOfferWithdrawalNotificationTests(PostgresFixture database)
{
    [Fact]
    public async Task PendingDeleteNotifiesTheWorkerDespiteFanoutFailureAndReplaysWithoutAnotherNotice()
    {
        var row = await SeedOfferAsync(database, title: new string('x', 498) + "🚀");
        var hub = new NotificationConsumerTestSupport.RecordingHub((_, _) => throw new InvalidOperationException("Backplane unavailable."));
        await using var api = await JobLifecycleApi.StartAsync(database, realtime: new RecipientRealtimePublisher(hub));
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var worker = Client(api.GetTestClient(), row.Worker);
        (await worker.GetStringAsync("/api/jobs/offers/received")).ShouldContain(row.Offer.Id);
        using var withdrawn = await owner.DeleteAsync(PathFor(row.Offer));
        withdrawn.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        await using var db = database.CreateContext();
        var notices = await db.Notifications.Where(n => n.RecipientId == row.Worker.Id).ToListAsync();
        var notice = Assert.Single(notices);
        notice.Message.ShouldStartWith("Hirer withdrew the offer for: ");
        notice.Message.ShouldEndWith("…");
        notice.Message.Length.ShouldBeLessThanOrEqualTo(Notification.MaxMessageLength);
        notice.SenderId.ShouldBe(row.Owner.Id);
        notice.ActionUrl.ShouldBe("/offers?tab=received");
        notice.IsRead.ShouldBeFalse();
        notice.IconUrl.ShouldBeNull();
        using var replay = await owner.DeleteAsync(PathFor(row.Offer));
        replay.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        (await worker.GetStringAsync("/api/jobs/offers/received")).ShouldNotContain(row.Offer.Id);
        (await worker.GetStringAsync("/api/notifications")).ShouldContain(notice.Id);
        (await owner.GetStringAsync("/api/notifications")).ShouldNotContain(notice.Id);
        Assert.Single(hub.Attempts).Notice.Id.ShouldBe(notice.Id);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(1);
    }

    [Theory]
    [InlineData("direct", false)]
    [InlineData("direct", true)]
    [InlineData("decline", false)]
    [InlineData("decline", true)]
    [InlineData("withdraw", true)]
    public async Task CompetingWriteUsesItsObservedOfferState(string competing, bool withdrawalWins)
    {
        var row = await SeedOfferAsync(database);
        var gate = new SaveGate(db => db.ChangeTracker.Entries<JobOffer>().Any(o => o.Entity.Id == row.Offer.Id));
        await using var paused = await JobLifecycleApi.StartAsync(database, gate);
        await using var active = await JobLifecycleApi.StartAsync(database);
        using var loserClient = Client(paused.GetTestClient(), withdrawalWins && competing != "withdraw" ? row.Worker : row.Owner);
        using var winnerClient = Client(active.GetTestClient(), withdrawalWins ? row.Owner : row.Worker);
        var loser = withdrawalWins && competing != "withdraw" ? CompeteAsync(loserClient, row.Offer, competing)
            : loserClient.DeleteAsync(PathFor(row.Offer));
        HttpResponseMessage winner;
        try
        {
            await gate.Entered;
            winner = await (withdrawalWins ? winnerClient.DeleteAsync(PathFor(row.Offer)) : CompeteAsync(winnerClient, row.Offer, competing));
        }
        finally { gate.Release(); }
        using var winnerResult = winner;
        using var loserResult = await loser;
        winnerResult.StatusCode.ShouldBe(withdrawalWins ? HttpStatusCode.NoContent : HttpStatusCode.OK);
        loserResult.StatusCode.ShouldBe(competing == "withdraw" ? HttpStatusCode.NoContent : HttpStatusCode.BadRequest);
        if (competing != "withdraw") (await loserResult.Content.ReadAsStringAsync()).ShouldContain("changed");
        await using var db = database.CreateContext();
        var offer = await db.JobOffers.IgnoreQueryFilters().SingleAsync(o => o.Id == row.Offer.Id);
        offer.IsDeleted.ShouldBe(withdrawalWins);
        offer.IsDeclined.ShouldBe(!withdrawalWins && competing == "decline");
        var hired = !withdrawalWins && competing != "decline";
        offer.IsAccepted.ShouldBe(hired);
        (offer.JobId is not null).ShouldBe(hired);
        (await db.Jobs.CountAsync(j => j.AuthorId == row.Owner.Id)).ShouldBe(hired ? 1 : 0);
        (await db.Chats.CountAsync(c => c.HirerId == row.Owner.Id)).ShouldBe(hired ? 1 : 0);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(withdrawalWins ? 1 : 0);
        if (!withdrawalWins && competing == "decline")
        {
            using var newRequest = Client(active.GetTestClient(), row.Owner);
            using var cleanup = await newRequest.DeleteAsync(PathFor(row.Offer));
            cleanup.StatusCode.ShouldBe(HttpStatusCode.NoContent);
            (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(0);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task NoticeAndWithdrawalShareACommitEvenWhenSaveOrCommitResultFails(bool ambiguousCommit)
    {
        var row = await SeedOfferAsync(database);
        var retry = new FailAfterCommit();
        var hub = new NotificationConsumerTestSupport.RecordingHub();
        await using var api = await JobLifecycleApi.StartAsync(database, ambiguousCommit ? retry : new FailNoticeInsert(),
            new RecipientRealtimePublisher(hub));
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var result = await owner.DeleteAsync(PathFor(row.Offer));
        result.StatusCode.ShouldBe(ambiguousCommit ? HttpStatusCode.NoContent : HttpStatusCode.BadRequest);
        await using var db = database.CreateContext();
        (await db.JobOffers.IgnoreQueryFilters().SingleAsync(o => o.Id == row.Offer.Id)).IsDeleted.ShouldBe(ambiguousCommit);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(ambiguousCommit ? 1 : 0);
        hub.Attempts.ShouldBeEmpty();
        if (ambiguousCommit) retry.Commits.ShouldBe(2);
    }

    [Fact]
    public async Task HistoricUnlinkedContractPreventsWithdrawal()
    {
        var row = await SeedOfferAsync(database);
        await using var db = database.CreateContext();
        db.Jobs.Add(new Job
        {
            Title = row.Offer.Title, Description = row.Offer.Description, ActualCost = row.Offer.Budget, Area = row.Offer.Area,
            AuthorId = row.Owner.Id, WorkerId = row.Worker.Id, StartedAt = DateTime.UtcNow, Status = JobStatusEnum.Accepted,
            Chat = new Chat { HirerId = row.Owner.Id, WorkerId = row.Worker.Id }, IsDeleted = true
        });
        await db.SaveChangesAsync();
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var result = await owner.DeleteAsync(PathFor(row.Offer));
        result.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await result.Content.ReadAsStringAsync()).ShouldContain("legacy job");
        (await db.JobOffers.AsNoTracking().SingleAsync(o => o.Id == row.Offer.Id)).IsDeleted.ShouldBeFalse();
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(0);
    }

    [Theory]
    [InlineData("withdraw", "900.005", true)]
    [InlineData("accept", "900.005", true)]
    [InlineData("withdraw", "900.015", false)]
    public async Task FractionalCentLegacyBudgetMatchesTheRoundedJobCost(string action, string budget, bool matches)
    {
        // JobOffers.Budget is unconstrained numeric; Jobs.ActualCost is numeric(18,2) and PostgreSQL rounds half away
        // from zero when storing it.
        var row = await SeedOfferAsync(database, budget: decimal.Parse(budget, System.Globalization.CultureInfo.InvariantCulture));
        await using var db = database.CreateContext();
        var legacy = new Job
        {
            Title = row.Offer.Title, Description = row.Offer.Description, ActualCost = 900.01m, Area = row.Offer.Area,
            AuthorId = row.Owner.Id, WorkerId = row.Worker.Id, StartedAt = DateTime.UtcNow, Status = JobStatusEnum.Accepted,
            Chat = new Chat { HirerId = row.Owner.Id, WorkerId = row.Worker.Id }, IsDeleted = true
        };
        db.Jobs.Add(legacy);
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        (await db.JobOffers.Where(o => o.Id == row.Offer.Id).Select(o => o.Budget).SingleAsync()).ShouldBe(row.Offer.Budget);
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var worker = Client(api.GetTestClient(), row.Worker);

        using var result = action == "withdraw"
            ? await owner.DeleteAsync(PathFor(row.Offer))
            : await CompeteAsync(worker, row.Offer, "direct");

        if (!matches)
        {
            result.StatusCode.ShouldBe(HttpStatusCode.NoContent);
            return;
        }
        result.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await result.Content.ReadAsStringAsync()).ShouldContain("legacy job");
        var offer = await db.JobOffers.IgnoreQueryFilters().AsNoTracking().SingleAsync(o => o.Id == row.Offer.Id);
        offer.IsDeleted.ShouldBeFalse();
        offer.JobId.ShouldBeNull();
        (await db.Jobs.IgnoreQueryFilters().CountAsync(j => j.AuthorId == row.Owner.Id)).ShouldBe(1);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(0);
    }

    [Theory]
    [InlineData("rejected")]
    [InlineData("Accepted")]
    [InlineData("pending")]
    public async Task UnsupportedOfferStatusIsRejectedBeforeAnyChange(string status)
    {
        var row = await SeedOfferAsync(database);
        var publisher = DispatchProxy.Create<IPublishEndpoint, RecordingPublishEndpoint>();
        await using var api = await JobLifecycleApi.StartAsync(database, publisher: publisher);
        using var worker = Client(api.GetTestClient(), row.Worker);

        using var result = await worker.PatchAsJsonAsync($"{PathFor(row.Offer)}/status", new { status });

        result.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        await using var db = database.CreateContext();
        var offer = await db.JobOffers.AsNoTracking().SingleAsync(o => o.Id == row.Offer.Id);
        offer.IsDeclined.ShouldBeFalse();
        offer.IsAccepted.ShouldBeFalse();
        offer.JobId.ShouldBeNull();
        ((RecordingPublishEndpoint)(object)publisher).Published.ShouldBeEmpty();
    }

    [Fact]
    public async Task WithdrawGuardsOwnershipAndHistoricalSelfOffers()
    {
        var row = await SeedOfferAsync(database, self: true);
        var outsider = CreateProfile("Other");
        await using var db = database.CreateContext();
        db.Add(outsider);
        await db.SaveChangesAsync();
        var hub = new NotificationConsumerTestSupport.RecordingHub();
        await using var api = await JobLifecycleApi.StartAsync(database, realtime: new RecipientRealtimePublisher(hub));
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var unrelated = Client(api.GetTestClient(), outsider);
        using var nonOwner = await unrelated.DeleteAsync(PathFor(row.Offer));
        using var missing = await owner.DeleteAsync("/api/jobs/offers/no-such-offer");
        nonOwner.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        missing.StatusCode.ShouldBe(HttpStatusCode.NotFound);
        using var withdrawn = await owner.DeleteAsync(PathFor(row.Offer));
        withdrawn.StatusCode.ShouldBe(HttpStatusCode.NoContent);
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Owner.Id || n.RecipientId == outsider.Id)).ShouldBe(0);
        hub.Attempts.ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task AcceptedGuardTakesPrecedenceOverDeletedReplay(bool linked)
    {
        var row = await SeedOfferAsync(database);
        await using var api = await JobLifecycleApi.StartAsync(database);
        using var worker = Client(api.GetTestClient(), row.Worker);
        await using var db = database.CreateContext();
        if (linked)
        {
            using var accepted = await CompeteAsync(worker, row.Offer, "direct");
            accepted.StatusCode.ShouldBe(HttpStatusCode.OK);
        }
        var offer = await db.JobOffers.SingleAsync(o => o.Id == row.Offer.Id);
        offer.IsAccepted = !linked; // A source link alone also prevents withdrawal.
        offer.IsDeleted = true;
        await db.SaveChangesAsync();
        using var owner = Client(api.GetTestClient(), row.Owner);
        using var request = await owner.DeleteAsync(PathFor(row.Offer));
        request.StatusCode.ShouldBe(HttpStatusCode.BadRequest);
        (await request.Content.ReadAsStringAsync()).ShouldContain("accepted job offer cannot be withdrawn");
        (await db.Notifications.CountAsync(n => n.RecipientId == row.Worker.Id)).ShouldBe(0);
    }

    internal static async Task<(Profile Owner, Profile Worker, JobOffer Offer)> SeedOfferAsync(PostgresFixture database,
        bool self = false, string title = "Build a site", decimal budget = 900m)
    {
        var owner = CreateProfile("Hirer");
        var worker = self ? owner : CreateProfile("Worker");
        var offer = new JobOffer
        {
            Title = title, Description = "Description", Budget = budget, Area = "Remote",
            AuthorId = owner.Id, Author = owner, WorkerId = worker.Id, Worker = worker
        };
        await using var db = database.CreateContext();
        db.Add(offer);
        await db.SaveChangesAsync();
        return (owner, worker, offer);
    }

    internal static string PathFor(JobOffer offer) => $"/api/jobs/offers/{offer.Id}";

    private static Task<HttpResponseMessage> CompeteAsync(HttpClient client, JobOffer offer, string action) => action == "direct"
        ? client.PatchAsync($"{PathFor(offer)}/accept", null)
        // Acceptance through /status is refused since #479, so the competing writers are /accept and a decline.
        : client.PatchAsJsonAsync($"{PathFor(offer)}/status", new { status = "declined" });
}

using System.Data.Common;
using System.Net;
using ExpertBridge.Application.Services;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Worker.Consumers;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Tests.Integration;

public sealed partial class ModerationContentTransitionTests
{
    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task ConfiguredAiHideNeverProbesMediaAndRestoreStillRequiresHead(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var media = await SeedDependentsAsync(kind, seed);
        await using var db = database.CreateContext();
        var clock = new ModerationTestClock();
        var expires = clock.GetUtcNow().AddMinutes(1);
        var detector = new TestDetector(true);
        var s3 = new FakeModerationS3 { Respond = _ => Task.FromResult(FakeModerationS3.Response(HttpStatusCode.ServiceUnavailable)) };
        using var configuration = FakeModerationS3.Configuration();
        configuration["AuditedAiModeration:Enabled"] = "true";
        configuration["AuditedAiModeration:ContentSchemaVerified"] = "true";
        configuration["AuditedAiModeration:PrivateImmutableMediaVerified"] = "true";
        configuration["AuditedAiModeration:LegacyWorkersQuiesced"] = "true";
        configuration["AuditedAiModeration:SystemActorId"] = "ai-verified";
        var registrations = new ServiceCollection()
            .AddLogging()
            .AddSingleton(db)
            .AddSingleton<IDbContextFactory<ExpertBridgeDbContext>>(new TestContextFactory(database.ConnectionString))
            .AddSingleton<TimeProvider>(clock)
            .AddSingleton<IOptionsSnapshot<NsfwThresholds>>(new TestThresholds())
            .AddSingleton<IAiContentDetection>(detector)
            // The Worker host's broker (MassTransit) is the only boundary doubled here.
            .AddSingleton(BrokerProxy.Create<IPublishEndpoint>())
            .AddAuditedAiModeration(configuration);
        s3.Register(registrations);
        using var provider = registrations.BuildServiceProvider();
        using var scope = provider.CreateScope();
        var handler = scope.ServiceProvider.GetRequiredService<AuditedAiModerationHandler>();

        // The rejected revision is hidden even though storage is unavailable; the hide never calls storage.
        await DeliverAi(kind, seed.Id, generation, expires, handler, db, detector);
        Assert.Empty(s3.Requests);
        Assert.Equal(0, s3.ClientsBuilt);
        Guid deletion;
        await using (var verify = database.CreateContext())
        {
            var target = await TargetAsync(verify, kind, seed.Id);
            Assert.True(target.IsDeleted);
            Assert.Equal((true, false), Flags(target));
            Assert.Equal("ai-verified", target.DeletedByActorId);
            deletion = target.CurrentDeletionEventId!.Value;
            Assert.True(await verify.AiModerationDecisions.AnyAsync(d => d.TargetId == seed.Id && d.DeletionEventId == deletion));
            Assert.Contains(media, (await verify.ContentDeletionMediaManifests.SingleAsync(m => m.DeletionEventId == deletion)).Attachments,
                StringComparison.Ordinal);
        }

        // Restore exposes the media again, so it still requires a successful HEAD for every exposed object.
        var command = scope.ServiceProvider.GetRequiredService<ModerationContentCommand>();
        Assert.Equal(ModerationContentStatus.MediaUnavailable, (await command.RestoreAsync(kind, seed.Id, deletion, Admin,
            "reviewed", Guid.NewGuid())).Status);
        Assert.Equal($"/{seed.Id}", Assert.Single(s3.Requests).PathAndQuery);
        s3.Respond = _ => Task.FromResult(FakeModerationS3.Response(HttpStatusCode.OK, etag: true));
        Assert.Equal(ModerationContentStatus.Applied, (await command.RestoreAsync(kind, seed.Id, deletion, Admin,
            "reviewed", Guid.NewGuid())).Status);
        Assert.Equal(2, s3.Requests.Count);
        Assert.All(s3.Requests, request => Assert.Equal(HttpMethod.Head, request.Method));
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task AiConsumersReviewCanonicalInputAndCommitOnlyOneDecision(ContentDeletionTargetKind kind, bool negative)
    {
        var seed = await SeedAsync(kind, onJob: kind == ContentDeletionTargetKind.Comment);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var media = negative ? await SeedDependentsAsync(kind, seed) : null;
        await using var db = database.CreateContext();
        var clock = new ModerationTestClock();
        var expires = clock.GetUtcNow().AddMinutes(1);
        var fakeAi = new TestDetector(negative);
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var (handler, command) = CreateAi(db, clock, fakeAi);
        await DeliverAi(kind, seed.Id, generation, expires, handler, db, fakeAi, publisher);
        // A new broker delivery (same logical key) does not call AI again or dispatch external work.
        await DeliverAi(kind, seed.Id, generation, expires, handler, db, fakeAi, publisher);
        fakeAi.Inputs.ShouldBe([kind == ContentDeletionTargetKind.Post ? "title original body" : "original body"]);
        ((BrokerProxy)(object)publisher).Published.ShouldBeEmpty();
        // Explicit replay with a contrary outcome also cannot supersede the winner.
        (await command.ApplyAiDecisionAsync(kind, seed.Id, generation, expires, Ai, !negative, new()))
            .Status.ShouldBe(ModerationContentStatus.OperationConflict);

        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, seed.Id);
        Flags(target).ShouldBe((true, !negative));
        target.IsDeleted.ShouldBe(negative);
        target.ModerationGeneration.ShouldBe(generation);
        var report = await verify.ModerationReports.SingleAsync(r => r.ContentId == seed.Id);
        report.AuthorId.ShouldBe(seed.ProfileId);
        report.IsNegative.ShouldBe(negative);
        // A clean decision needs no moderator action; only a rejection stays pending review.
        report.IsResolved.ShouldBe(!negative);
        report.ContentType.ShouldBe(kind == ContentDeletionTargetKind.Post ? ContentTypes.Post : ContentTypes.Comment);
        var receipt = await verify.AiModerationDecisions.SingleAsync(r => r.TargetId == seed.Id);
        receipt.ReportId.ShouldBe(report.Id);
        receipt.DeletionEventId.ShouldBe(target.CurrentDeletionEventId);
        receipt.CleanFollowUpPending.ShouldBe(!negative);
        (await verify.ContentDeletionAuditEvents.CountAsync(a => a.TargetId == seed.Id)).ShouldBe(negative ? 1 : 0);
        if (negative)
        {
            var manifest = await verify.ContentDeletionMediaManifests.SingleAsync(m => m.DeletionEventId == receipt.DeletionEventId);
            manifest.Attachments.ShouldContain(media!);
            (await verify.ModerationTransitionIntents.CountAsync(i => i.AuditEventId == receipt.DeletionEventId)).ShouldBe(1);
        }
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, "unversioned")]
    [InlineData(ContentDeletionTargetKind.Post, "expired")]
    [InlineData(ContentDeletionTargetKind.Post, "stale")]
    [InlineData(ContentDeletionTargetKind.Post, "disabled")]
    [InlineData(ContentDeletionTargetKind.Comment, "unversioned")]
    [InlineData(ContentDeletionTargetKind.Comment, "expired")]
    [InlineData(ContentDeletionTargetKind.Comment, "stale")]
    [InlineData(ContentDeletionTargetKind.Comment, "disabled")]
    public async Task AiConsumersDiscardIneligibleWorkBeforeReview(ContentDeletionTargetKind kind, string reason)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        if (reason == "stale")
        {
            await EditAsync(kind, seed.Id);
        }
        await using var db = database.CreateContext();
        var clock = new ModerationTestClock();
        var fakeAi = new TestDetector(true);
        var (handler, _) = CreateAi(db, clock, fakeAi, enabled: reason != "disabled");
        await DeliverAi(kind, seed.Id, reason == "unversioned" ? null : generation,
            clock.GetUtcNow().AddMinutes(reason == "expired" ? 0 : 1), handler, db, fakeAi);
        fakeAi.Inputs.ShouldBeEmpty();
        await AssertNoAiDecision(kind, seed.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, "author", true)]
    [InlineData(ContentDeletionTargetKind.Comment, "author", false)]
    [InlineData(ContentDeletionTargetKind.Comment, "ancestry", true)]
    [InlineData(ContentDeletionTargetKind.Comment, "ancestry", false)]
    public async Task AiConsumersDoNotReviewWorkTheDecisionCannotApplyUntilItBecomesEligible(ContentDeletionTargetKind kind,
        string blocker, bool negative)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        await SetBlockedAsync(true);
        await using var db = database.CreateContext();
        var clock = new ModerationTestClock();
        var expires = clock.GetUtcNow().AddMinutes(1);
        var fakeAi = new TestDetector(negative);
        var (handler, _) = CreateAi(db, clock, fakeAi);

        // Every periodic redelivery of an ineligible revision is a cheap no-op, not another AI review.
        await DeliverAi(kind, seed.Id, generation, expires, handler, db, fakeAi);
        await DeliverAi(kind, seed.Id, generation, expires, handler, db, fakeAi);
        fakeAi.Inputs.ShouldBeEmpty();
        await SetBlockedAsync(false);
        await AssertNoAiDecision(kind, seed.Id);

        // No terminal receipt is written: the same revision is reviewed once its author or ancestry is available again.
        await DeliverAi(kind, seed.Id, generation, expires, handler, db, fakeAi);
        fakeAi.Inputs.Count.ShouldBe(1);
        await using var verify = database.CreateContext();
        var receipt = await verify.AiModerationDecisions.SingleAsync(r => r.TargetId == seed.Id);
        receipt.Generation.ShouldBe(generation);
        (receipt.DeletionEventId is not null).ShouldBe(negative);

        async Task SetBlockedAsync(bool blocked)
        {
            await using var updates = database.CreateContext();
            if (blocker == "author")
            {
                (await updates.Profiles.IgnoreQueryFilters().Where(p => p.Id == seed.ProfileId)
                    .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsDeleted, blocked))).ShouldBe(1);
            }
            else
            {
                // A fixture toggle of the ancestor's visibility (bypassing the audited-transition guard as superuser).
                (await LegacyVisibility.WriteAsync(updates, () => updates.Posts.IgnoreQueryFilters().Where(p => p.Id == seed.PostId)
                    .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsDeleted, blocked)))).ShouldBe(1);
            }
        }
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false, false)]
    [InlineData(ContentDeletionTargetKind.Post, true, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false, true)]
    [InlineData(ContentDeletionTargetKind.Comment, true, false)]
    public async Task AiResultCannotApplyIfWorkExpiredOrRevisionChangedDuringReview(ContentDeletionTargetKind kind,
        bool negative, bool expireInsteadOfEdit)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        await using var db = database.CreateContext();
        var clock = new ModerationTestClock();
        var expires = clock.GetUtcNow().AddMinutes(1);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var ct = timeout.Token;
        var reached = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fakeAi = new TestDetector(negative, async () =>
        {
            reached.SetResult();
            await resume.Task.WaitAsync(ct);
        });
        var (handler, _) = CreateAi(db, clock, fakeAi);
        var pending = DeliverAi(kind, seed.Id, generation, expires, handler, db, fakeAi);
        try
        {
            await reached.Task.WaitAsync(ct);
            if (expireInsteadOfEdit)
            {
                clock.Now = expires;
            }
            else
            {
                await EditAsync(kind, seed.Id);
            }
        }
        finally
        {
            resume.TrySetResult();
            await pending;
        }
        fakeAi.Inputs.Count.ShouldBe(1);
        await AssertNoAiDecision(kind, seed.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task FailedAiCommitRollsBackBothOutcomes(ContentDeletionTargetKind kind, bool negative)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var interceptor = new RejectAiCommit();
        var command = Command(interceptors: [interceptor]);
        var result = await Should.ThrowAsync<InvalidOperationException>(() => command.ApplyAiDecisionAsync(kind,
            seed.Id, generation, DateTimeOffset.UtcNow.AddMinutes(2), Ai, negative, new()));
        result.ShouldBeSameAs(interceptor.Failure);
        interceptor.Reached.ShouldBeTrue();
        await AssertNoAiDecision(kind, seed.Id);
        await using var db = database.CreateContext();
        (await db.PostEnrichmentWork.AnyAsync(w => w.PostId == seed.Id)).ShouldBeFalse();
        if (negative)
        {
            interceptor.EventId.ShouldNotBeNull();
            (await db.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == interceptor.EventId)).ShouldBeFalse();
            (await db.ContentDeletionMediaManifests.AnyAsync(m => m.DeletionEventId == interceptor.EventId)).ShouldBeFalse();
        }
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    public async Task CompetingAiOutcomesCannotBothCommitForOneGeneration(ContentDeletionTargetKind kind, bool negativeWins)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var barrier = new BeforeTargetLock(pause: true);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var ct = timeout.Token;
        var expires = DateTimeOffset.UtcNow.AddMinutes(2);
        var losing = Command(interceptors: [barrier]).ApplyAiDecisionAsync(kind, seed.Id, generation, expires,
            Ai, !negativeWins, new(), ct);
        try
        {
            await barrier.Reached.Task.WaitAsync(ct);
            (await Command().ApplyAiDecisionAsync(kind, seed.Id, generation, expires, Ai, negativeWins, new(), ct))
                .Status.ShouldBe(ModerationContentStatus.Applied);
        }
        finally
        {
            barrier.Resume.TrySetResult();
            (await losing).Status.ShouldBe(ModerationContentStatus.OperationConflict);
        }
        await using var verify = database.CreateContext();
        (await verify.ModerationReports.SingleAsync(r => r.ContentId == seed.Id)).IsNegative.ShouldBe(negativeWins);
        (await verify.AiModerationDecisions.SingleAsync(r => r.TargetId == seed.Id)).CleanFollowUpPending.ShouldBe(!negativeWins);
        (await verify.ContentDeletionAuditEvents.CountAsync(a => a.TargetId == seed.Id)).ShouldBe(negativeWins ? 1 : 0);
        Flags(await TargetAsync(verify, kind, seed.Id)).ShouldBe((true, !negativeWins));
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task AmbiguousAiCommitIsRecoveredFromTheDecisionReceipt(ContentDeletionTargetKind kind, bool negative)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var interceptor = new LoseCommitAcknowledgment();
        var command = new ModerationContentCommand(new TestContextFactory(database.ConnectionString, [interceptor], 0), new TestMediaGate());
        var result = await command.ApplyAiDecisionAsync(kind, seed.Id, generation, DateTimeOffset.UtcNow.AddMinutes(2),
            Ai, negative, new());
        result.Status.ShouldBe(ModerationContentStatus.Applied);
        interceptor.CommitCount.ShouldBe(1);
        await using var verify = database.CreateContext();
        var receipt = await verify.AiModerationDecisions.SingleAsync(r => r.TargetId == seed.Id);
        receipt.DeletionEventId.ShouldBe(result.EventId);
        receipt.CleanFollowUpPending.ShouldBe(!negative);
        (await verify.ModerationReports.SingleAsync(r => r.ContentId == seed.Id)).Id.ShouldBe(receipt.ReportId);
    }

    [Fact]
    public async Task UnversionedJobPostingStillUsesItsLegacyCleanPipelineWhenAuditedAiDisabled()
    {
        var seed = await SeedAsync(ContentDeletionTargetKind.Comment, onJob: true);
        await using var db = database.CreateContext();
        var fakeAi = new TestDetector(false);
        var (handler, _) = CreateAi(db, new ModerationTestClock(), fakeAi, enabled: false);
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var consumer = PostConsumer(handler, db, fakeAi, publisher);
        await consumer.Consume(BrokerProxy.Create<ConsumeContext<DetectInappropriatePostMessage>>(new DetectInappropriatePostMessage
        {
            PostId = seed.JobId, Title = "legacy title", Content = "legacy input", AuthorId = seed.ProfileId, IsJobPosting = true
        }));
        fakeAi.Inputs.ShouldBe(["legacy title legacy input"]);
        ((BrokerProxy)(object)publisher).Published.Select(x => x.GetType()).ShouldBe([typeof(TagPostMessage), typeof(EmbedPostMessage)]);
        await using var verify = database.CreateContext();
        (await verify.JobPostings.SingleAsync(j => j.Id == seed.JobId)).IsProcessed.ShouldBeTrue();
        (await verify.ModerationReports.SingleAsync(r => r.ContentId == seed.JobId)).ContentType.ShouldBe(ContentTypes.JobPosting);
        (await verify.AiModerationDecisions.CountAsync(r => r.TargetId == seed.JobId)).ShouldBe(0);
    }

    private (AuditedAiModerationHandler Handler, ModerationContentCommand Command) CreateAi(ExpertBridgeDbContext db,
        TimeProvider clock, TestDetector detector, bool enabled = true)
    {
        var command = new ModerationContentCommand(new TestContextFactory(database.ConnectionString),
            new SqlModerationMediaGate(), new ModerationTestObjectVerifier(), clock);
        return (new AuditedAiModerationHandler(AuditedAiModerationPipelineTests.Readiness(clock, enabled), db,
            detector, command, new TestThresholds(), NullLogger<AuditedAiModerationHandler>.Instance,
            new AuditedPostEnrichmentMode(true), BrokerProxy.Create<IPublishEndpoint>()), command);
    }

    private static Task DeliverAi(ContentDeletionTargetKind kind, string id, long? generation, DateTimeOffset? expires,
        AuditedAiModerationHandler handler, ExpertBridgeDbContext db, TestDetector fakeAi, IPublishEndpoint? publisher = null) =>
        kind == ContentDeletionTargetKind.Post
            ? PostConsumer(handler, db, fakeAi, publisher ?? BrokerProxy.Create<IPublishEndpoint>()).Consume(
                BrokerProxy.Create<ConsumeContext<DetectInappropriatePostMessage>>(new DetectInappropriatePostMessage
                {
                    PostId = id, Title = "untrusted title", Content = "untrusted body", IsJobPosting = false,
                    ModerationGeneration = generation, ModerationExpiresAt = expires
                }))
            : new InappropriateCommentDetectionConsumer(handler).Consume(
                BrokerProxy.Create<ConsumeContext<DetectInappropriateCommentMessage>>(new DetectInappropriateCommentMessage
                {
                    CommentId = id, Content = "untrusted body", ModerationGeneration = generation,
                    ModerationExpiresAt = expires
                }));

    private static InappropriatePostDetectionConsumer PostConsumer(AuditedAiModerationHandler handler,
        ExpertBridgeDbContext db, TestDetector fakeAi, IPublishEndpoint publisher) =>
        new(NullLogger<InappropriatePostDetectionConsumer>.Instance, fakeAi, db, new TestThresholds(), null!, publisher, handler);

    private static (bool Processed, bool Safe) Flags(IContentWithDeletionAudit target) => target switch
    {
        Post p => (p.IsProcessed, p.IsSafeContent),
        Comment c => (c.IsProcessed, c.IsSafeContent),
        _ => throw new ArgumentOutOfRangeException(nameof(target))
    };

    private async Task AssertNoAiDecision(ContentDeletionTargetKind kind, string id)
    {
        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, id);
        target.IsDeleted.ShouldBeFalse();
        target.CurrentDeletionEventId.ShouldBeNull();
        Flags(target).ShouldBe((false, false));
        (await verify.ModerationReports.AnyAsync(r => r.ContentId == id)).ShouldBeFalse();
        (await verify.AiModerationDecisions.AnyAsync(r => r.TargetId == id)).ShouldBeFalse();
        (await verify.ContentDeletionAuditEvents.AnyAsync(r => r.TargetId == id)).ShouldBeFalse();
    }

    private sealed class TestDetector(bool negative, Func<Task>? pause = null) : IAiContentDetection
    {
        public List<string> Inputs { get; } = [];

        public async Task<InappropriateLanguageDetectionResponse?> DetectAsync(string text)
        {
            Inputs.Add(text);
            if (pause is not null)
            {
                await pause();
            }
            return new InappropriateLanguageDetectionResponse { Toxicity = negative ? 0.9 : 0.0 };
        }
    }

    private sealed class TestThresholds : IOptionsSnapshot<NsfwThresholds>
    {
        public NsfwThresholds Value { get; } = new() { Toxicity = 0.7 };
        public NsfwThresholds Get(string? name) => Value;
    }

    private sealed class RejectAiCommit : DbTransactionInterceptor
    {
        public InvalidOperationException Failure { get; } = new("Fixture: AI commit rejected.");
        public bool Reached { get; private set; }
        public Guid? EventId { get; private set; }
        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            var decision = eventData.Context!.ChangeTracker.Entries<AiModerationDecisionRecord>().Single().Entity;
            Reached = true;
            EventId = decision.DeletionEventId;
            throw Failure;
        }
    }
}

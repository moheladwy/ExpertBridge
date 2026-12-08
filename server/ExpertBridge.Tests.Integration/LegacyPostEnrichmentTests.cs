using ExpertBridge.Api.Services;
using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Application.Services;
using ExpertBridge.Application.Settings;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Requests.CreatePost;
using ExpertBridge.Contract.Requests.EditPost;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using ExpertBridge.Worker.Consumers;
using ExpertBridge.Worker.PeriodicJobs.PostModeration;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pgvector;
using Quartz;

namespace ExpertBridge.Tests.Integration;

/// <summary>Regular Post tags and embeddings while the audited enrichment outbox is not enabled (the default).</summary>
public sealed class LegacyPostEnrichmentTests(PostgresFixture database) : IClassFixture<PostgresFixture>
{
    private static readonly Vector Output = new(Enumerable.Repeat(0.25f, 1024).ToArray());
    private static readonly AuditedPostEnrichmentMode LegacyMode = new(false);
    private static readonly AuditedPostEnrichmentMode AuditedMode = new(true);
    private static readonly TrustedModerationActor Admin = TrustedModerationActor.FromAuthorizedAdmin("legacy-admin");
    private readonly ModerationTestClock clock = new() { Now = DateTimeOffset.UtcNow };

    [Fact]
    public async Task ByDefaultCreatedAndEditedPostsAreEnrichedAtTheirCurrentRevision()
    {
        var author = await SeedAuthorAsync();
        var tags = new TagModel($"legacy-{author}");
        var vectors = new EmbeddingModel();
        string postId = null!;
        var created = await ApiAsync(author, async (service, profile) => postId = (await service.CreatePostAsync(
            new CreatePostRequest { Title = "Legacy title", Content = "A post body long enough to pass validation." }, profile)).Id);

        var (requests, interests) = await DeliverAsync(created, LegacyMode, moderation: false, tags, vectors);
        requests.ShouldAllBe(message => message is TagPostMessage || message is EmbedPostMessage);
        requests.Count.ShouldBe(2);
        requests.OfType<TagPostMessage>().Single().Content.ShouldBeNull();
        requests.OfType<EmbedPostMessage>().Single().Content.ShouldBeNull();
        tags.Inputs.ShouldBe([("Legacy title", "A post body long enough to pass validation.")]);
        vectors.Inputs.ShouldBe(["Legacy title A post body long enough to pass validation."]);
        await AssertEnrichedAsync(postId, author, generation: 1, $"legacy-{author}");
        interests.OfType<UserInterestsUpdatedMessage>().Select(m => m.UserProfileId).ShouldBe([author]);

        var edited = await ApiAsync(author, (service, profile) => service.EditPostAsync(postId,
            new EditPostRequest { Content = "An edited body that is long enough to pass validation." }, profile));
        await using (var cleared = database.CreateContext())
        {
            var post = await cleared.Posts.SingleAsync(p => p.Id == postId);
            (post.IsTagged, post.Embedding).ShouldBe((false, null));
        }

        await DeliverAsync(edited, LegacyMode, moderation: false, tags, vectors);
        tags.Inputs.Last().ShouldBe(("Legacy title", "An edited body that is long enough to pass validation."));
        vectors.Inputs.Last().ShouldBe("Legacy title An edited body that is long enough to pass validation.");
        await AssertEnrichedAsync(postId, author, generation: 2, $"legacy-{author}");
    }

    [Fact]
    public async Task AuditedEnrichmentModeKeepsTheLegacyPostRoutesInert()
    {
        var author = await SeedAuthorAsync();
        string postId = null!;
        var created = await ApiAsync(author, async (service, profile) => postId = (await service.CreatePostAsync(
            new CreatePostRequest { Title = "Audited title", Content = "A post body long enough to pass validation." }, profile)).Id);
        var tags = new TagModel("audited-mode");
        var vectors = new EmbeddingModel();

        var (requests, _) = await DeliverAsync(created, AuditedMode, moderation: false, tags, vectors);
        requests.ShouldBeEmpty();
        // Even a stray legacy payload for a regular Post does nothing while the audited outbox owns enrichment.
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var legacy = Legacy(tags, vectors, publisher, AuditedMode, moderation: false);
        await TagConsumer(legacy).Consume(Context(new TagPostMessage { PostId = postId, IsJobPosting = false }));
        await EmbedConsumer(legacy).Consume(Context(new EmbedPostMessage { PostId = postId, IsJobPosting = false }));

        tags.Inputs.ShouldBeEmpty();
        vectors.Inputs.ShouldBeEmpty();
        ((BrokerProxy)(object)publisher).Published.ShouldBeEmpty();
        await using var verify = database.CreateContext();
        var post = await verify.Posts.SingleAsync(p => p.Id == postId);
        (post.IsTagged, post.Embedding).ShouldBe((false, null));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task AResultIsNotWrittenAfterAnEditOrHideCommitsDuringTheModelCall(bool embed, bool hide)
    {
        var author = await SeedAuthorAsync();
        var postId = await SeedPostAsync(author);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task PauseAsync()
        {
            entered.TrySetResult();
            await release.Task;
        }
        var tags = new TagModel($"stale-{postId}", embed ? null : PauseAsync);
        var vectors = new EmbeddingModel(embed ? PauseAsync : null);
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var legacy = Legacy(tags, vectors, publisher, LegacyMode, moderation: false);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));

        var pending = embed ? legacy.EmbedAsync(postId, timeout.Token) : legacy.TagAsync(postId, timeout.Token);
        try
        {
            await entered.Task.WaitAsync(timeout.Token);
            if (hide)
            {
                (await ModerationTestHides.AdminAsync(database, Command(), ContentDeletionTargetKind.Post, postId, 1, Admin,
                    ct: timeout.Token)).Status.ShouldBe(ModerationContentStatus.Applied);
            }
            else
            {
                await using var db = database.CreateContext();
                (await db.Posts.Where(p => p.Id == postId)
                    .ExecuteUpdateAsync(set => set.SetProperty(p => p.Content, "edited during the model call"), timeout.Token))
                    .ShouldBe(1);
            }
        }
        finally
        {
            release.TrySetResult();
        }

        (await pending).ShouldBeFalse();
        await using var verify = database.CreateContext();
        var saved = await verify.Posts.IgnoreQueryFilters().SingleAsync(p => p.Id == postId);
        (saved.IsTagged, saved.Language, saved.Embedding).ShouldBe((false, null, null));
        saved.IsDeleted.ShouldBe(hide);
        (await verify.PostTags.AnyAsync(t => t.PostId == postId)).ShouldBeFalse();
        (await verify.UserInterests.AnyAsync(i => i.ProfileId == author)).ShouldBeFalse();
        ((BrokerProxy)(object)publisher).Published.ShouldBeEmpty();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WithAuditedAiModerationOnLegacyEnrichmentFollowsOnlyACleanDecision(bool negative)
    {
        var author = await SeedAuthorAsync();
        var postId = await SeedPostAsync(author);
        var tags = new TagModel($"moderated-{postId}");
        var vectors = new EmbeddingModel();
        // Not yet reviewed: no model work for an unprocessed revision while AI moderation is on.
        var early = Legacy(tags, vectors, BrokerProxy.Create<IPublishEndpoint>(), LegacyMode, moderation: true);
        (await early.TagAsync(postId, default)).ShouldBeFalse();
        (await early.EmbedAsync(postId, default)).ShouldBeFalse();
        tags.Inputs.ShouldBeEmpty();
        vectors.Inputs.ShouldBeEmpty();

        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        await using (var db = database.CreateContext())
        {
            var handler = new AuditedAiModerationHandler(AuditedAiModerationPipelineTests.Readiness(clock), db,
                new Detector(negative), Command(), new Thresholds(), NullLogger<AuditedAiModerationHandler>.Instance,
                LegacyMode, publisher);
            await handler.HandleAsync(ContentDeletionTargetKind.Post, postId, 1, clock.GetUtcNow().AddMinutes(5), default);
        }

        var requests = ((BrokerProxy)(object)publisher).Published;
        if (negative)
        {
            requests.ShouldBeEmpty();
            return;
        }
        requests.Select(m => m.GetType()).ShouldBe([typeof(TagPostMessage), typeof(EmbedPostMessage)], ignoreOrder: true);
        await DeliverRequestsAsync(requests, LegacyMode, moderation: true, tags, vectors);
        await AssertEnrichedAsync(postId, author, generation: 1, $"moderated-{postId}");
    }

    [Fact]
    public async Task PeriodicRetryRequeuesOnlyPublicPostsMissingAnEffect()
    {
        var author = await SeedAuthorAsync();
        var missingBoth = await SeedPostAsync(author);
        var missingEmbedding = await SeedPostAsync(author, tagged: true);
        var complete = await SeedPostAsync(author, tagged: true, embedded: true);
        var hidden = await SeedPostAsync(author);
        (await ModerationTestHides.AdminAsync(database, Command(), ContentDeletionTargetKind.Post, hidden, 1, Admin))
            .Status.ShouldBe(ModerationContentStatus.Applied);
        var unavailableAuthor = await SeedAuthorAsync();
        var orphaned = await SeedPostAsync(unavailableAuthor);
        await using (var setup = database.CreateContext())
        {
            (await setup.Profiles.Where(p => p.Id == unavailableAuthor)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.IsDeleted, true))).ShouldBe(1);
        }
        string[] seeded = [missingBoth, missingEmbedding, complete, hidden, orphaned];

        var legacy = await RunPeriodicAsync(LegacyMode);
        legacy.OfType<TagPostMessage>().Select(m => m.PostId).Where(seeded.Contains).ShouldBe([missingBoth]);
        legacy.OfType<EmbedPostMessage>().Select(m => m.PostId).Where(seeded.Contains)
            .ShouldBe([missingBoth, missingEmbedding], ignoreOrder: true);
        legacy.OfType<TagPostMessage>().ShouldAllBe(m => !m.IsJobPosting && m.Content == null);
        legacy.OfType<EmbedPostMessage>().ShouldAllBe(m => !m.IsJobPosting && m.Content == null);

        (await RunPeriodicAsync(AuditedMode)).ShouldBeEmpty();
    }

    private async Task<IReadOnlyList<object>> RunPeriodicAsync(AuditedPostEnrichmentMode mode)
    {
        await using var db = database.CreateContext();
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var job = new PostsModerationPeriodicWorker(db, publisher,
            AuditedAiModerationPipelineTests.Readiness(clock, enabled: false), mode);
        await job.Execute(BrokerProxy.Create<IJobExecutionContext>());
        return ((BrokerProxy)(object)publisher).Published;
    }

    private async Task AssertEnrichedAsync(string postId, string author, long generation, string tag)
    {
        await using var verify = database.CreateContext();
        var post = await verify.Posts.SingleAsync(p => p.Id == postId);
        post.ModerationGeneration.ShouldBe(generation);
        post.IsTagged.ShouldBeTrue();
        post.Language.ShouldBe("en");
        post.Embedding.ShouldBe(Output);
        (await verify.PostTags.Where(t => t.PostId == postId).Select(t => t.Tag.EnglishName).ToArrayAsync()).ShouldBe([tag]);
        (await verify.UserInterests.Where(i => i.ProfileId == author).Select(i => i.Tag.EnglishName).ToArrayAsync())
            .ShouldBe([tag]);
    }

    private async Task<(List<object> Requests, List<object> Interests)> DeliverAsync(IEnumerable<object> apiMessages,
        AuditedPostEnrichmentMode mode, bool moderation, TagModel tags, EmbeddingModel vectors)
    {
        var requests = new List<object>();
        foreach (var message in apiMessages.OfType<PostProcessingPipelineMessage>())
        {
            var publisher = BrokerProxy.Create<IPublishEndpoint>();
            await new PostProcessingPipelineConsumer(NullLogger<PostProcessingPipelineConsumer>.Instance, publisher,
                AuditedAiModerationPipelineTests.Readiness(clock, moderation), mode).Consume(Context(message));
            requests.AddRange(((BrokerProxy)(object)publisher).Published);
        }
        return (requests, await DeliverRequestsAsync(requests, mode, moderation, tags, vectors));
    }

    private async Task<List<object>> DeliverRequestsAsync(IEnumerable<object> requests, AuditedPostEnrichmentMode mode,
        bool moderation, TagModel tags, EmbeddingModel vectors)
    {
        var published = new List<object>();
        foreach (var request in requests)
        {
            var publisher = BrokerProxy.Create<IPublishEndpoint>();
            var legacy = Legacy(tags, vectors, publisher, mode, moderation);
            await (request switch
            {
                TagPostMessage tag => TagConsumer(legacy).Consume(Context(tag)),
                EmbedPostMessage embed => EmbedConsumer(legacy).Consume(Context(embed)),
                _ => throw new InvalidOperationException($"Unexpected {request.GetType().Name}.")
            });
            published.AddRange(((BrokerProxy)(object)publisher).Published);
        }
        return published;
    }

    private async Task<IReadOnlyList<object>> ApiAsync(string profileId, Func<PostService, Profile, Task> act)
    {
        await using var db = database.CreateContext();
        var author = await db.Profiles.SingleAsync(p => p.Id == profileId);
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var service = new PostService(db, null!, new TaggingService(db, publisher), new NotificationFacade(publisher),
            NullLogger<PostService>.Instance, null!, publisher, new CreatePostRequestValidator(), new EditPostRequestValidator());
        await act(service, author);
        return ((BrokerProxy)(object)publisher).Published;
    }

    private LegacyPostEnrichment Legacy(TagModel tags, EmbeddingModel vectors, IPublishEndpoint publisher,
        AuditedPostEnrichmentMode mode, bool moderation) =>
        new(new ContextFactory(database), tags, vectors, publisher, AuditedAiModerationPipelineTests.Readiness(clock, moderation),
            mode, clock, NullLogger<LegacyPostEnrichment>.Instance);

    private static PostTaggingConsumer TagConsumer(LegacyPostEnrichment legacy) =>
        new(NullLogger<PostTaggingConsumer>.Instance, null!, null!, legacy);

    private static PostEmbeddingConsumer EmbedConsumer(LegacyPostEnrichment legacy) =>
        new(NullLogger<PostEmbeddingConsumer>.Instance, null!, null!, null!, legacy);

    private static ConsumeContext<T> Context<T>(T message) where T : class => BrokerProxy.Create<ConsumeContext<T>>(message);

    private ModerationContentCommand Command() =>
        new(new ContextFactory(database), new SqlModerationMediaGate(), new ModerationTestObjectVerifier(), clock);

    private async Task<string> SeedAuthorAsync()
    {
        await using var db = database.CreateContext();
        var key = Guid.NewGuid().ToString("N");
        var user = new User
        {
            Email = $"{key}@example.test", Username = key, ProviderId = $"provider-{key}", FirstName = "Legacy",
            LastName = "Author"
        };
        var profile = new Profile
        {
            User = user, Email = user.Email, Username = user.Username, FirstName = user.FirstName, LastName = user.LastName
        };
        db.Profiles.Add(profile);
        await db.SaveChangesAsync();
        return profile.Id;
    }

    private async Task<string> SeedPostAsync(string author, bool tagged = false, bool embedded = false)
    {
        await using var db = database.CreateContext();
        var post = new Post
        {
            AuthorId = author, Title = "seed title", Content = $"seed body {Guid.NewGuid():N}", IsTagged = tagged,
            Embedding = embedded ? Output : null
        };
        db.Posts.Add(post);
        await db.SaveChangesAsync();
        return post.Id;
    }

    private sealed class ContextFactory(PostgresFixture fixture) : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => fixture.CreateContext();
    }

    private sealed class TagModel(string englishName, Func<Task>? pause = null) : IPostTagModel
    {
        public List<(string Title, string Body)> Inputs { get; } = [];

        public async Task<PostCategorizerResponse?> GenerateTagsAsync(string title, string body)
        {
            Inputs.Add((title, body));
            if (pause is not null) await pause();
            return new()
            {
                Language = "en",
                Tags = [new() { EnglishName = englishName, ArabicName = $"تصنيف {englishName}", Description = "Category" }]
            };
        }
    }

    private sealed class EmbeddingModel(Func<Task>? pause = null) : IEmbeddingService
    {
        public List<string> Inputs { get; } = [];

        public async Task<Vector> GenerateEmbedding(string text)
        {
            Inputs.Add(text);
            if (pause is not null) await pause();
            return Output;
        }
    }

    private sealed class Detector(bool negative) : IAiContentDetection
    {
        public Task<InappropriateLanguageDetectionResponse?> DetectAsync(string text) =>
            Task.FromResult<InappropriateLanguageDetectionResponse?>(new() { Toxicity = negative ? 0.9 : 0.0 });
    }

    private sealed class Thresholds : IOptionsSnapshot<NsfwThresholds>
    {
        public NsfwThresholds Value { get; } = new() { Toxicity = 0.7 };
        public NsfwThresholds Get(string? name) => Value;
    }
}

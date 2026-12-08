using System.Data.Common;
using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.ManyToManyRelationships.UserInterests;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Tags;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Pgvector;

namespace ExpertBridge.Tests.Integration;

public sealed class PostEnrichmentDispatchTests(PostgresFixture database) : IClassFixture<PostgresFixture>
{
    private const ContentDeletionTargetKind Kind = ContentDeletionTargetKind.Post;
    private static readonly TrustedModerationActor Ai = TrustedModerationActor.FromConfiguredAi("test-ai");
    private static readonly TrustedModerationActor Admin = TrustedModerationActor.FromAuthorizedAdmin("test-admin");
    private static readonly Vector Output = new(Enumerable.Repeat(0.125f, 1024).ToArray());
    private readonly TestClock clock = new(DateTimeOffset.UtcNow);

    [Fact]
    public async Task CleanDecisionEnrichesCanonicalPostExactlyOnceAcrossDispatchers()
    {
        var post = await QueueCleanPostAsync();
        var tags = new TagModel();
        var vectors = new EmbeddingModel();
        var first = Dispatcher(tags, vectors);
        var second = Dispatcher(tags, vectors);

        await first.DispatchPendingAsync(default);
        await second.DispatchPendingAsync(default);

        tags.Inputs.ShouldBe([(post.Title, post.Content)]);
        vectors.Inputs.ShouldBe([$"{post.Title} {post.Content}"]);
        await using var verify = database.CreateContext();
        var saved = await verify.Posts.SingleAsync(p => p.Id == post.Id);
        saved.ModerationGeneration.ShouldBe(post.ModerationGeneration);
        saved.IsTagged.ShouldBeTrue();
        saved.Language.ShouldBe("en");
        saved.Embedding.ShouldBe(Output);
        (await verify.PostTags.Where(t => t.PostId == post.Id).Select(t => t.Tag.EnglishName).ToArrayAsync())
            .ShouldBe(["dispatch-test"]);
        (await verify.PostEnrichmentWork.CountAsync(w => w.PostId == post.Id && w.CompletedAt != null)).ShouldBe(2);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task CommittedTagsBecomeTheAuthorsInterestsAndRefreshTheirEmbedding(bool alreadyInterested)
    {
        var post = await QueueCleanPostAsync();
        var tagName = $"interest-{post.Id}";
        if (alreadyInterested)
        {
            await using var setup = database.CreateContext();
            var tag = new Tag { EnglishName = tagName, ArabicName = $"تصنيف {tagName}", Description = "Category" };
            setup.UserInterests.Add(new UserInterest { ProfileId = post.AuthorId, Tag = tag });
            await setup.SaveChangesAsync();
        }
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        await Dispatcher(new TagModel(englishName: tagName), new EmbeddingModel(), publisher).DispatchPendingAsync(default);

        await using var verify = database.CreateContext();
        (await verify.Posts.SingleAsync(p => p.Id == post.Id)).IsTagged.ShouldBeTrue();
        (await verify.UserInterests.Where(i => i.ProfileId == post.AuthorId).Select(i => i.Tag.EnglishName).ToArrayAsync())
            .ShouldBe([tagName]);
        // Published after commit, once for the tag effect (the embedding effect does not change interests).
        ((BrokerProxy)(object)publisher).Published.OfType<UserInterestsUpdatedMessage>().Select(m => m.UserProfileId)
            .ShouldBe([post.AuthorId]);
    }

    [Fact]
    public async Task LegacyTagWriterCannotMutateARegularPost()
    {
        var post = await QueueCleanPostAsync();
        await using var db = database.CreateContext();
        var broker = BrokerProxy.Create<IPublishEndpoint>();
        var legacy = new TaggingService(db, broker);
        var exception = await Record.ExceptionAsync(() => legacy.AddRawTagsToPostAsync(
            post.Id, post.AuthorId, isJobPosting: false, new() { Language = "legacy", Tags = [] }));

        await using var verify = database.CreateContext();
        (await verify.Posts.SingleAsync(p => p.Id == post.Id)).IsTagged.ShouldBeFalse();
        ((BrokerProxy)(object)broker).Published.ShouldBeEmpty();
        exception.ShouldBeOfType<InvalidOperationException>();
    }

    [Fact]
    public async Task LeaseExpiredBeforeInputReadDoesNotAcknowledgeUndeliveredWork()
    {
        var post = await QueueCleanPostAsync();
        var tags = new TagModel();
        var vectors = new EmbeddingModel();
        await Dispatcher(tags, vectors, new AdvanceAfterFirstClaim(clock)).DispatchPendingAsync(default);

        tags.Inputs.ShouldBe([(post.Title, post.Content)]);
        vectors.Inputs.ShouldBe([$"{post.Title} {post.Content}"]);
    }

    [Fact]
    public async Task EditedInputIsNotReadByTheModels()
    {
        var post = await QueueCleanPostAsync();
        await ChangePostAsync(post, hide: false, default);
        var tags = new TagModel();
        var vectors = new EmbeddingModel();
        await Dispatcher(tags, vectors).DispatchPendingAsync(default);

        tags.Inputs.ShouldBeEmpty();
        vectors.Inputs.ShouldBeEmpty();
        await using var verify = database.CreateContext();
        (await verify.PostEnrichmentWork.CountAsync(w => w.PostId == post.Id && w.CompletedAt != null)).ShouldBe(2);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task EditsAndHidesCommittedDuringEitherModelPreventTheResultWrite(bool embed, bool hide)
    {
        var post = await QueueCleanPostAsync();
        // Isolate the in-flight kind; the other kind has its own independent guard and theory case.
        await using (var setup = database.CreateContext())
        {
            var other = embed ? PostEnrichmentKind.Tags : PostEnrichmentKind.Embedding;
            (await setup.PostEnrichmentWork.Where(w => w.PostId == post.Id && w.Kind == other)
                .ExecuteDeleteAsync()).ShouldBe(1);
        }
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        async Task PauseModelAsync()
        {
            entered.TrySetResult();
            await release.Task;
        }
        var tags = new TagModel(embed ? null : PauseModelAsync, "stale-result");
        var vectors = new EmbeddingModel(embed ? PauseModelAsync : null);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var pending = Dispatcher(tags, vectors).DispatchPendingAsync(timeout.Token);
        try
        {
            await entered.Task.WaitAsync(timeout.Token);
            // Competing dispatcher must not duplicate a live claim; the competing mutation must not wait on AI.
            (await Dispatcher(tags, vectors).DispatchPendingAsync(timeout.Token)).ShouldBe(0);
            await ChangePostAsync(post, hide, timeout.Token);
        }
        finally
        {
            release.TrySetResult();
            await pending;
        }

        await using var verify = database.CreateContext();
        var saved = await verify.Posts.IgnoreQueryFilters().SingleAsync(p => p.Id == post.Id);
        saved.IsTagged.ShouldBeFalse();
        saved.Language.ShouldBeNull();
        saved.Embedding.ShouldBeNull();
        saved.IsDeleted.ShouldBe(hide);
        (await verify.PostTags.AnyAsync(t => t.PostId == post.Id)).ShouldBeFalse();
        (await verify.Tags.AnyAsync(t => t.EnglishName == "stale-result")).ShouldBeFalse();
        (await verify.UserInterests.AnyAsync(i => i.ProfileId == post.AuthorId)).ShouldBeFalse();
    }

    [Fact]
    public async Task FailedModelLeavesOnlyItsEffectRetryable()
    {
        var post = await QueueCleanPostAsync();
        var tags = new TagModel(() => Task.FromException(new IOException("Test transport failure")));
        var vectors = new EmbeddingModel();
        await Dispatcher(tags, vectors).DispatchPendingAsync(default);

        await using (var verify = database.CreateContext())
        {
            var saved = await verify.Posts.SingleAsync(p => p.Id == post.Id);
            saved.IsTagged.ShouldBeFalse();
            saved.Embedding.ShouldBe(Output);
            var pending = await verify.PostEnrichmentWork.SingleAsync(w => w.PostId == post.Id && w.CompletedAt == null);
            pending.Kind.ShouldBe(PostEnrichmentKind.Tags);
            pending.LeaseToken.ShouldNotBeNull();
        }
        var recoveredTags = new TagModel();
        var retry = Dispatcher(recoveredTags, vectors);
        (await retry.DispatchPendingAsync(default)).ShouldBe(0);
        clock.Advance(TimeSpan.FromMinutes(3));
        (await retry.DispatchPendingAsync(default)).ShouldBe(1);
        recoveredTags.Inputs.ShouldBe([(post.Title, post.Content)]);
        vectors.Inputs.ShouldBe([$"{post.Title} {post.Content}"]);
        await using var final = database.CreateContext();
        (await final.Posts.SingleAsync(p => p.Id == post.Id)).IsTagged.ShouldBeTrue();
        (await final.PostEnrichmentWork.AnyAsync(w => w.PostId == post.Id && w.CompletedAt == null)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PersistedEffectAndAcknowledgementAgreeAfterCommitFailure(bool commitHappened)
    {
        var post = await QueueCleanPostAsync();
        var tags = new TagModel(englishName: post.Id);
        var vectors = new EmbeddingModel();
        await Dispatcher(tags, vectors, new FailFirstCommit(commitHappened)).DispatchPendingAsync(default);

        await using (var verify = database.CreateContext())
        {
            var work = await verify.PostEnrichmentWork.SingleAsync(w => w.PostId == post.Id && w.Kind == PostEnrichmentKind.Tags);
            (work.CompletedAt is not null).ShouldBe(commitHappened);
            (await verify.PostTags.AnyAsync(t => t.PostId == post.Id)).ShouldBe(commitHappened);
            (await verify.Tags.AnyAsync(t => t.EnglishName == post.Id)).ShouldBe(commitHappened);
            (await verify.Posts.SingleAsync(p => p.Id == post.Id)).IsTagged.ShouldBe(commitHappened);
        }

        clock.Advance(TimeSpan.FromMinutes(3));
        var recovered = new TagModel(englishName: post.Id);
        (await Dispatcher(recovered, vectors).DispatchPendingAsync(default)).ShouldBe(commitHappened ? 0 : 1);
        recovered.Inputs.Count.ShouldBe(commitHappened ? 0 : 1);
        await using var final = database.CreateContext();
        (await final.PostTags.CountAsync(t => t.PostId == post.Id)).ShouldBe(1);
        (await final.PostEnrichmentWork.CountAsync(w => w.PostId == post.Id && w.CompletedAt != null)).ShouldBe(2);
    }

    [Fact]
    public async Task AuthorizedRestoreEnrichesAnAiRejectedPostWithoutChangingModerationFlags()
    {
        var post = await QueueCleanPostAsync(reject: true);
        await using (var db = database.CreateContext())
        {
            var rejected = await db.AiModerationDecisions.SingleAsync(d => d.TargetId == post.Id);
            (await Command().RestoreAsync(Kind, post.Id, rejected.DeletionEventId!.Value, Admin, "approved", Guid.NewGuid()))
                .Status.ShouldBe(ModerationContentStatus.Applied);
        }
        var tags = new TagModel();
        var vectors = new EmbeddingModel();
        await Dispatcher(tags, vectors).DispatchPendingAsync(default);

        tags.Inputs.ShouldBe([(post.Title, post.Content)]);
        vectors.Inputs.ShouldBe([$"{post.Title} {post.Content}"]);
        await using var verify = database.CreateContext();
        var saved = await verify.Posts.SingleAsync(p => p.Id == post.Id);
        saved.ModerationGeneration.ShouldBe(post.ModerationGeneration + 1);
        saved.IsTagged.ShouldBeTrue();
        saved.Embedding.ShouldBe(Output);
        saved.IsProcessed.ShouldBeTrue();
        saved.IsSafeContent.ShouldBeFalse();
        (await verify.AiModerationDecisions.CountAsync(d => d.TargetId == post.Id)).ShouldBe(1);
        (await verify.ContentDeletionAuditEvents.CountAsync(a => a.TargetId == post.Id)).ShouldBe(2);
        (await verify.UserInterests.CountAsync(i => i.ProfileId == post.AuthorId)).ShouldBe(1);
    }

    private async Task ChangePostAsync(Post post, bool hide, CancellationToken ct)
    {
        if (hide)
        {
            (await ModerationTestHides.AdminAsync(database, Command(), Kind, post.Id, post.ModerationGeneration, Admin, ct: ct))
                .Status.ShouldBe(ModerationContentStatus.Applied);
        }
        else
        {
            await using var db = database.CreateContext();
            (await db.Posts.Where(p => p.Id == post.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.Content, "edited while model work was bound to old input"), ct))
                .ShouldBe(1);
        }
    }

    private async Task<Post> QueueCleanPostAsync(bool reject = false)
    {
        await using var db = database.CreateContext();
        // Class-private disposable database; keep each worker test's poll independent of earlier cases.
        await db.PostEnrichmentWork.ExecuteDeleteAsync();
        var key = Guid.NewGuid().ToString("N");
        var user = new User
        {
            Email = $"{key}@example.test", Username = key, ProviderId = $"provider-{key}",
            FirstName = "Test", LastName = "Author"
        };
        var profile = new Profile
        {
            User = user, Email = user.Email, Username = user.Username, FirstName = user.FirstName, LastName = user.LastName
        };
        var post = new Post { Author = profile, AuthorId = profile.Id, Title = $"title {key}", Content = $"body {key}" };
        db.Posts.Add(post);
        await db.SaveChangesAsync();
        (await Command().ApplyAiDecisionAsync(Kind, post.Id, post.ModerationGeneration,
            clock.GetUtcNow().AddMinutes(5), Ai, reject, new())).Status
            .ShouldBe(ModerationContentStatus.Applied);
        return post;
    }

    private ModerationContentCommand Command() => new(new TestContextFactory(database), new SqlModerationMediaGate(), clock: clock);

    private AuditedPostEnrichmentDispatcher Dispatcher(TagModel tags, EmbeddingModel vectors, params IInterceptor[] interceptors) =>
        Dispatcher(tags, vectors, BrokerProxy.Create<IPublishEndpoint>(), interceptors);

    private AuditedPostEnrichmentDispatcher Dispatcher(TagModel tags, EmbeddingModel vectors, IPublishEndpoint publisher,
        params IInterceptor[] interceptors) =>
        new(new TestContextFactory(database, interceptors), tags, vectors, publisher, clock,
            NullLogger<AuditedPostEnrichmentDispatcher>.Instance);

    private sealed class TestContextFactory(PostgresFixture fixture, params IInterceptor[] interceptors)
        : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => new(new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(fixture.ConnectionString, o => o.UseVector()).AddInterceptors(interceptors).Options);
    }

    private sealed class TestClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
        public void Advance(TimeSpan by) => now = now.Add(by);
    }

    private sealed class AdvanceAfterFirstClaim(TestClock clock) : DbCommandInterceptor
    {
        private bool _advanced;

        public override ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command, CommandExecutedEventData eventData,
            DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (!_advanced && command.CommandText.Contains("FOR UPDATE SKIP LOCKED", StringComparison.Ordinal))
            {
                _advanced = true;
                clock.Advance(TimeSpan.FromMinutes(3));
            }
            return ValueTask.FromResult(result);
        }
    }

    private sealed class FailFirstCommit(bool commitHappened) : DbTransactionInterceptor
    {
        private bool _failed;

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            if (!commitHappened) FailOnce();
            return ValueTask.FromResult(result);
        }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            if (commitHappened) FailOnce();
            return Task.CompletedTask;
        }

        private void FailOnce()
        {
            if (_failed) return;
            _failed = true;
            throw new IOException("Fixture commit failure");
        }
    }

    private sealed class TagModel(Func<Task>? pause = null, string englishName = "dispatch-test") : IPostTagModel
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
}

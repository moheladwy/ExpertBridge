using System.Data.Common;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Requests.CreateComment;
using ExpertBridge.Contract.Requests.CreatePost;
using ExpertBridge.Contract.Requests.EditComment;
using ExpertBridge.Contract.Requests.EditPost;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Notifications;
using ExpertBridge.Worker.PeriodicJobs.CommentsModeration;
using ExpertBridge.Worker.PeriodicJobs.PostModeration;
using ExpertBridge.Worker.Services;
using MassTransit;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging.Abstractions;
using Quartz;

namespace ExpertBridge.Tests.Integration;

public sealed partial class ModerationContentTransitionTests
{
    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task ApiProducerPublishesTheSaveRevisionDespiteAnotherCommittedEdit(ContentDeletionTargetKind kind, bool create)
    {
        var seed = await SeedAsync(kind);
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var saved = new AfterInputSave(kind, id => EditAsync(kind, id));
        await using var db = new TestContextFactory(database.ConnectionString, [saved, new AfterInputCommit(saved)]).CreateDbContext();
        var profiles = kind == ContentDeletionTargetKind.Comment ? db.Profiles.AsNoTracking() : db.Profiles;
        var author = await profiles.SingleAsync(p => p.Id == seed.ProfileId);
        var notifications = new NotificationFacade(publisher);
        var tags = new TaggingService(db, publisher);
        var published = ((BrokerProxy)(object)publisher).Published;
        string? publishedId;
        long? publishedGeneration;
        DateTimeOffset? expires;
        if (kind == ContentDeletionTargetKind.Post)
        {
            var service = new PostService(db, null!, tags, notifications, NullLogger<PostService>.Instance, null!, publisher,
                new CreatePostRequestValidator(), new EditPostRequestValidator());
            if (create)
            {
                await service.CreatePostAsync(new CreatePostRequest
                {
                    Title = "Save revision fixture", Content = "A post with enough text to pass validation."
                }, author);
            }
            else
            {
                await service.EditPostAsync(seed.Id, new EditPostRequest { Title = "Title-only revision" }, author);
            }
            var message = published.OfType<PostProcessingPipelineMessage>().Single();
            (publishedId, publishedGeneration, expires) = (message.PostId, message.ModerationGeneration, message.ModerationExpiresAt);
            message.IsJobPosting.ShouldBeFalse();
            message.Title.ShouldBeNull();
            message.Content.ShouldBeNull();
        }
        else
        {
            var service = new CommentService(db, null!, notifications, tags, NullLogger<CommentService>.Instance, publisher,
                new CreateCommentRequestValidator(), new EditCommentRequestValidator());
            if (create)
            {
                await service.CreateCommentAsync(new CreateCommentRequest
                {
                    PostId = seed.PostId, Content = "A comment with enough text to pass validation."
                }, author);
            }
            else
            {
                await service.EditCommentAsync(seed.Id, new EditCommentRequest { Content = "Edited input." }, author);
            }
            var message = published.OfType<DetectInappropriateCommentMessage>().Single();
            (publishedId, publishedGeneration, expires) = (message.CommentId, message.ModerationGeneration, message.ModerationExpiresAt);
            message.Content.ShouldBeNull();
        }
        publishedId.ShouldBe(saved.Id);
        saved.Generation.ShouldBe(create ? 1 : 2);
        publishedGeneration.ShouldBe(saved.Generation);
        (expires > DateTimeOffset.UtcNow).ShouldBeTrue();
        (await ReadGenerationAsync(kind, publishedId!)).ShouldBe(saved.Generation + 1);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    public async Task PeriodicModerationRetriesOnlyUnprocessedKeysWithoutSettingSafetyFlags(ContentDeletionTargetKind kind,
        bool enabled)
    {
        var pending = await SeedAsync(kind);
        var legacy = await SeedAsync(kind);
        await EditAsync(kind, pending.Id);
        await using var db = database.CreateContext();
        if (kind == ContentDeletionTargetKind.Post)
        {
            await db.Posts.Where(p => p.Id == legacy.Id).ExecuteUpdateAsync(set => set
                .SetProperty(p => p.IsProcessed, true).SetProperty(p => p.IsTagged, true));
        }
        else
        {
            await db.Comments.Where(c => c.Id == legacy.Id).ExecuteUpdateAsync(set => set.SetProperty(c => c.IsProcessed, true));
        }

        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var clock = new ModerationTestClock();
        var readiness = AuditedAiModerationPipelineTests.Readiness(clock, enabled);
        IJob job = kind == ContentDeletionTargetKind.Post
            ? new PostsModerationPeriodicWorker(db, publisher, readiness, new AuditedPostEnrichmentMode(true))
            : new CommentsModerationPeriodicWorker(db, publisher, readiness);
        await job.Execute(BrokerProxy.Create<IJobExecutionContext>());
        var all = ((BrokerProxy)(object)publisher).Published;
        if (enabled)
        {
            var actual = all.Select(message => message switch
            {
                DetectInappropriatePostMessage p => (Id: p.PostId, Generation: p.ModerationGeneration, Expires: p.ModerationExpiresAt, p.Content),
                DetectInappropriateCommentMessage c => (Id: c.CommentId, Generation: c.ModerationGeneration, Expires: c.ModerationExpiresAt, c.Content),
                _ => throw new InvalidOperationException("Legacy enrichment message was published.")
            }).ToArray();
            var target = actual.Single(item => item.Id == pending.Id);
            target.Generation.ShouldBe(await ReadGenerationAsync(kind, pending.Id));
            target.Expires.ShouldBe(clock.Now + AuditedModerationWork.Lifetime);
            target.Content.ShouldBeNull();
            actual.Any(item => item.Id == legacy.Id).ShouldBeFalse();
        }
        else
        {
            all.ShouldBeEmpty();
        }
        await using var verify = database.CreateContext();
        Flags(await TargetAsync(verify, kind, legacy.Id)).ShouldBe((true, false));
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, "author-deleted")]
    [InlineData(ContentDeletionTargetKind.Comment, "author-deleted")]
    [InlineData(ContentDeletionTargetKind.Comment, "thread-hidden")]
    [InlineData(ContentDeletionTargetKind.Comment, "parent-hidden")]
    public async Task PeriodicModerationDoesNotResendTargetsThePrecheckWouldDefer(ContentDeletionTargetKind kind, string reason)
    {
        var eligible = await SeedAsync(kind);
        var blocked = await SeedAsync(kind);
        switch (reason)
        {
            case "author-deleted":
                await using (var setup = database.CreateContext())
                {
                    (await setup.Profiles.Where(p => p.Id == blocked.ProfileId)
                        .ExecuteUpdateAsync(set => set.SetProperty(p => p.IsDeleted, true))).ShouldBe(1);
                }
                break;
            case "thread-hidden":
                (await ModerationTestHides.AdminAsync(database, Command(), ContentDeletionTargetKind.Post, blocked.PostId,
                    await ReadGenerationAsync(ContentDeletionTargetKind.Post, blocked.PostId), Admin))
                    .Status.ShouldBe(ModerationContentStatus.Applied);
                break;
            default:
                (await ModerationTestHides.AdminAsync(database, Command(), ContentDeletionTargetKind.Comment, blocked.ParentId,
                    await ReadGenerationAsync(ContentDeletionTargetKind.Comment, blocked.ParentId), Admin))
                    .Status.ShouldBe(ModerationContentStatus.Applied);
                break;
        }
        var blockedGeneration = await ReadGenerationAsync(kind, blocked.Id);
        // The handler's pre-check (kept as defense) would defer this revision without calling AI.
        (await Command().CanApplyAiDecisionAsync(kind, blocked.Id, blockedGeneration)).ShouldBeFalse();

        await using var db = database.CreateContext();
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var readiness = AuditedAiModerationPipelineTests.Readiness(new ModerationTestClock());
        IJob job = kind == ContentDeletionTargetKind.Post
            ? new PostsModerationPeriodicWorker(db, publisher, readiness, new AuditedPostEnrichmentMode(true))
            : new CommentsModerationPeriodicWorker(db, publisher, readiness);
        await job.Execute(BrokerProxy.Create<IJobExecutionContext>());

        var sent = ((BrokerProxy)(object)publisher).Published.Select(message => message switch
        {
            DetectInappropriatePostMessage p => p.PostId,
            DetectInappropriateCommentMessage c => c.CommentId,
            _ => throw new InvalidOperationException("Unexpected message.")
        }).ToHashSet();
        sent.ShouldContain(eligible.Id);
        sent.ShouldNotContain(blocked.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task EditRacingACommittedHideReturnsNotFoundInsteadOfAConcurrencyFailure(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var hide = new AfterFirstUnlockedTargetRead(kind, async () =>
            (await Command().ApplyAiDecisionAsync(kind, seed.Id, generation, DateTimeOffset.UtcNow.AddMinutes(2), Ai, true,
                new())).Status.ShouldBe(ModerationContentStatus.Applied));
        await using var db = new TestContextFactory(database.ConnectionString, [hide]).CreateDbContext();
        var author = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == seed.ProfileId);
        var publisher = BrokerProxy.Create<IPublishEndpoint>();
        var notifications = new NotificationFacade(publisher);
        var tags = new TaggingService(db, publisher);

        // The edit reads the visible row, then a hide commits before the edit writes.
        if (kind == ContentDeletionTargetKind.Post)
        {
            var service = new PostService(db, null!, tags, notifications, NullLogger<PostService>.Instance, null!, publisher,
                new CreatePostRequestValidator(), new EditPostRequestValidator());
            await Should.ThrowAsync<PostNotFoundException>(() =>
                service.EditPostAsync(seed.Id, new EditPostRequest { Content = "Edited after the hide." }, author));
        }
        else
        {
            var service = new CommentService(db, null!, notifications, tags, NullLogger<CommentService>.Instance, publisher,
                new CreateCommentRequestValidator(), new EditCommentRequestValidator());
            await Should.ThrowAsync<CommentNotFoundException>(() =>
                service.EditCommentAsync(seed.Id, new EditCommentRequest { Content = "Edited after the hide." }, author));
        }

        hide.Fired.ShouldBeTrue();
        ((BrokerProxy)(object)publisher).Published.ShouldBeEmpty();
        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, seed.Id);
        target.IsDeleted.ShouldBeTrue();
        target.ModerationGeneration.ShouldBe(generation);
        (await ReadMetadataAsync(verify, kind, seed.Id)).Body.ShouldBe("original body");
    }

    private sealed class AfterFirstUnlockedTargetRead(ContentDeletionTargetKind kind, Func<Task> competingWrite)
        : DbCommandInterceptor
    {
        public bool Fired { get; private set; }

        public override async ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command,
            CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            var table = kind == ContentDeletionTargetKind.Post ? "FROM \"Posts\"" : "FROM \"Comments\"";
            if (!Fired && command.CommandText.Contains(table, StringComparison.Ordinal) &&
                !command.CommandText.Contains(" FOR ", StringComparison.Ordinal))
            {
                Fired = true;
                await competingWrite();
            }
            return result;
        }
    }

    private sealed class AfterInputSave(ContentDeletionTargetKind kind, Func<string, Task> concurrentEdit) : SaveChangesInterceptor
    {
        public string? Id { get; private set; }
        public long Generation { get; private set; }

        public override async ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result,
            CancellationToken cancellationToken = default)
        {
            if (Id is null)
            {
                var db = eventData.Context!;
                var content = kind == ContentDeletionTargetKind.Post
                    ? (IContentWithDeletionAudit)db.ChangeTracker.Entries<Post>().Single().Entity
                    : db.ChangeTracker.Entries<Comment>().Single().Entity;
                Id = content is Post p ? p.Id : ((Comment)content).Id;
                Generation = content.ModerationGeneration;
                if (db.Database.CurrentTransaction is null)
                    await EditOnceAsync();
            }
            return result;
        }

        private bool _edited;

        internal async Task EditOnceAsync()
        {
            if (Id is null || _edited) return;
            _edited = true;
            await concurrentEdit(Id);
        }
    }

    private sealed class AfterInputCommit(AfterInputSave saved) : DbTransactionInterceptor
    {
        public override Task TransactionCommittedAsync(System.Data.Common.DbTransaction transaction,
            TransactionEndEventData eventData, CancellationToken cancellationToken = default) => saved.EditOnceAsync();
    }
}

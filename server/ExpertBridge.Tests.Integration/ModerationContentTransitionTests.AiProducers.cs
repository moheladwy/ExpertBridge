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
using ExpertBridge.Notifications;
using ExpertBridge.Worker.PeriodicJobs.CommentsModeration;
using ExpertBridge.Worker.PeriodicJobs.PostModeration;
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
            ? new PostsModerationPeriodicWorker(db, publisher, readiness)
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

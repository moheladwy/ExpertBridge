// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Data.Common;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.CommentVotes;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.ManyToManyRelationships.PostTags;
using ExpertBridge.Core.Entities.Media.CommentMedia;
using ExpertBridge.Core.Entities.Media.PostMedia;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.PostVotes;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Tags;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Data.Interceptors;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;

namespace ExpertBridge.Tests.Integration;

/// <summary>Exercises the shared owner-delete transition on migrated PostgreSQL.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class OwnerDeleteContentTests(PostgresFixture database)
{
    private static readonly DateTime OriginalEdit = new(2025, 1, 2, 3, 4, 5, DateTimeKind.Utc);
    private static readonly DateTime OriginalStamp = OriginalEdit.AddHours(1);

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_StampsTheHostTimeProvider(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind, false);
        var clock = new ModerationTestClock { Now = new DateTimeOffset(2031, 4, 5, 6, 7, 8, TimeSpan.Zero) };
        using var services = new ServiceCollection()
            .AddSingleton<IDbContextFactory<ExpertBridgeDbContext>>(new TestContextFactory(database.ConnectionString, []))
            .AddSingleton<TimeProvider>(clock)
            .AddScoped<OwnerDeleteContentCommand>()
            .BuildServiceProvider();
        using var scope = services.CreateScope();
        (await scope.ServiceProvider.GetRequiredService<OwnerDeleteContentCommand>()
                .ExecuteAsync(kind, seed.TargetId, seed.UserId, Guid.NewGuid()))
            .ShouldBe(OwnerDeleteContentResult.NoContent);

        await using var verify = database.CreateContext();
        var deletion = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.TargetId);
        deletion.OccurredAt.ShouldBe(clock.Now.UtcDateTime);
        (await TargetAsync(verify, kind, seed.TargetId)).DeletedAt.ShouldBe(clock.Now.UtcDateTime);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task OwnerDelete_RecordsOneCurrentEventAndPreservesContent(ContentDeletionTargetKind kind, bool onJob)
    {
        var seed = await SeedAsync(kind, onJob);
        var operationId = Guid.NewGuid();
        await SeedDependentsAsync(kind, seed);

        var command = CreateCommand();
        (await command.ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.NoContent);

        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, seed.TargetId);
        target.IsDeleted.ShouldBeTrue();
        var history = await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.TargetId).ToListAsync();
        history.Count.ShouldBe(1);
        var deletion = history.Single();
        deletion.OperationId.ShouldBe(operationId);
        deletion.TargetKind.ShouldBe(kind);
        deletion.Action.ShouldBe(ContentDeletionAction.Delete);
        deletion.ActorType.ShouldBe(ContentDeletionActorType.User);
        deletion.ActorId.ShouldBe(seed.UserId);
        deletion.RestoresDeletionEventId.ShouldBeNull();
        deletion.OccurredAt.ShouldNotBeNull();
        deletion.OccurredAt.Value.Kind.ShouldBe(DateTimeKind.Utc);
        target.CurrentDeletionEventId.ShouldBe(deletion.Id);
        target.DeletedBy.ShouldBe(ContentDeletionActorType.User);
        target.DeletedByActorId.ShouldBe(seed.UserId);
        target.DeletedAt.ShouldBe(deletion.OccurredAt);
        target.DeletionReason.ShouldBe(deletion.Reason);

        var (authorId, body, created, updated, lastModified) = target switch
        {
            Post p => (p.AuthorId, p.Content, p.CreatedAt, p.UpdatedAt, p.LastModified),
            Comment c => (c.AuthorId, c.Content, c.CreatedAt, c.UpdatedAt, c.LastModified),
            _ => throw new InvalidOperationException()
        };
        authorId.ShouldBe(seed.ProfileId);
        body.ShouldBe("original body");
        created.ShouldBe(seed.CreatedAt);
        updated.ShouldBe(OriginalEdit);
        lastModified.ShouldBe(OriginalStamp);
        var child = await verify.Comments.IgnoreQueryFilters().SingleAsync(c => c.Id == seed.ChildId);
        child.IsDeleted.ShouldBeFalse();
        child.CurrentDeletionEventId.ShouldBeNull();
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == seed.ChildId)).ShouldBeFalse();
        if (target is Post post)
        {
            post.Title.ShouldBe("title");
            (await verify.PostTags.SingleAsync(x => x.PostId == seed.TargetId)).TagId.ShouldBe(seed.TargetId);
            (await verify.PostVotes.SingleAsync(x => x.PostId == seed.TargetId)).IsUpvote.ShouldBeTrue();
            (await verify.PostMedias.SingleAsync(x => x.PostId == seed.TargetId)).Key.ShouldBe(seed.TargetId);
            child.PostId.ShouldBe(seed.TargetId);
        }
        else if (target is Comment comment)
        {
            (await verify.CommentVotes.SingleAsync(x => x.CommentId == seed.TargetId)).IsUpvote.ShouldBeTrue();
            (await verify.CommentMedias.SingleAsync(x => x.CommentId == seed.TargetId)).Key.ShouldBe(seed.TargetId);
            child.ParentCommentId.ShouldBe(comment.Id);
            if (onJob)
            {
                comment.JobPostingId.ShouldNotBeNull();
                child.JobPostingId.ShouldBe(comment.JobPostingId);
                (await verify.JobPostings.AnyAsync(p => p.Id == comment.JobPostingId)).ShouldBeTrue();
            }
        }
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task LegacyTrackedRemove_CannotHideAuditedContent(ContentDeletionTargetKind kind, bool synchronous)
    {
        var seed = await SeedAsync(kind);
        await using (var attempt = database.CreateContext())
        {
            attempt.Remove((object)await TargetAsync(attempt, kind, seed.TargetId));
            if (synchronous)
            {
                Should.Throw<InvalidOperationException>(() => attempt.SaveChanges())
                    .Message.ShouldContain("audited content deletion command");
            }
            else
            {
                (await Should.ThrowAsync<InvalidOperationException>(() => attempt.SaveChangesAsync()))
                    .Message.ShouldContain("audited content deletion command");
            }
        }

        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.TargetId)).IsDeleted.ShouldBeFalse();
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == seed.TargetId)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_ExactReplayDoesNotAppendAnEvent(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var operationId = Guid.NewGuid();
        var command = CreateCommand();
        (await command.ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.NoContent);

        (await command.ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.NoContent);

        await using var verify = database.CreateContext();
        var deletion = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.TargetId);
        deletion.OperationId.ShouldBe(operationId);
        var target = await TargetAsync(verify, kind, seed.TargetId);
        target.CurrentDeletionEventId.ShouldBe(deletion.Id);
        target.DeletedAt.ShouldBe(deletion.OccurredAt);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, ContentDeletionActorType.Ai)]
    [InlineData(ContentDeletionTargetKind.Comment, ContentDeletionActorType.Ai)]
    [InlineData(ContentDeletionTargetKind.Post, ContentDeletionActorType.Admin)]
    [InlineData(ContentDeletionTargetKind.Comment, ContentDeletionActorType.Admin)]
    [InlineData(ContentDeletionTargetKind.Post, null)]
    [InlineData(ContentDeletionTargetKind.Comment, null)]
    public async Task OwnerDelete_SupersedesAnExistingHideWithoutRewritingHistory(ContentDeletionTargetKind kind,
        ContentDeletionActorType? originalActor)
    {
        var seed = await SeedAsync(kind);
        var original = await HideAsync(kind, seed.TargetId, originalActor);
        var operationId = Guid.NewGuid();

        (await CreateCommand().ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.NoContent);

        await using var verify = database.CreateContext();
        var history = await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.TargetId).ToListAsync();
        history.Count.ShouldBe(2);
        var retained = history.Single(e => e.Id == original.Id);
        retained.Action.ShouldBe(original.Action);
        retained.ActorType.ShouldBe(original.ActorType);
        retained.ActorId.ShouldBe(original.ActorId);
        retained.OccurredAt.ShouldBe(original.OccurredAt);
        retained.Reason.ShouldBe(original.Reason);
        var deletion = history.Single(e => e.OperationId == operationId);
        deletion.ActorId.ShouldBe(seed.UserId);
        deletion.ActorType.ShouldBe(ContentDeletionActorType.User);
        deletion.Reason.ShouldBeNull();
        var target = await TargetAsync(verify, kind, seed.TargetId);
        target.IsDeleted.ShouldBeTrue();
        target.CurrentDeletionEventId.ShouldBe(deletion.Id);
        target.DeletedAt.ShouldBe(deletion.OccurredAt);
        target.DeletionReason.ShouldBeNull();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_NonOwnerCannotDistinguishHiddenFromMissing(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var other = await SeedAsync(kind);
        var command = CreateCommand();
        var operationId = Guid.NewGuid();

        (await command.ExecuteAsync(kind, seed.TargetId, other.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.Forbidden);
        (await command.ExecuteAsync(kind, seed.TargetId, seed.ProfileId, operationId))
            .ShouldBe(OwnerDeleteContentResult.Forbidden);
        var hide = await HideAsync(kind, seed.TargetId, ContentDeletionActorType.Admin);
        var missing = await command.ExecuteAsync(kind, Guid.NewGuid().ToString(), other.UserId, operationId);
        missing.ShouldBe(OwnerDeleteContentResult.NoContent);
        (await command.ExecuteAsync(kind, seed.TargetId, other.UserId, operationId)).ShouldBe(missing);

        await using var verify = database.CreateContext();
        var retained = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.TargetId);
        retained.Id.ShouldBe(hide.Id);
        (await TargetAsync(verify, kind, seed.TargetId)).CurrentDeletionEventId.ShouldBe(hide.Id);
    }

    [Fact]
    public async Task OwnerDelete_ReusingAnOperationForAnotherTargetDoesNotDeleteIt()
    {
        var seed = await SeedAsync(ContentDeletionTargetKind.Post);
        var operationId = Guid.NewGuid();
        var command = CreateCommand();

        (await command.ExecuteAsync(ContentDeletionTargetKind.Post, seed.TargetId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.NoContent);
        (await command.ExecuteAsync(ContentDeletionTargetKind.Comment, seed.ChildId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.OperationConflict);

        await using var verify = database.CreateContext();
        (await verify.Comments.SingleAsync(c => c.Id == seed.ChildId)).CurrentDeletionEventId.ShouldBeNull();
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == seed.ChildId)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_WhenRestoreCommitsFirst_ReloadsAndDeletesLiveTarget(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var original = await HideAsync(kind, seed.TargetId, ContentDeletionActorType.Ai);
        var gate = new PauseBeforeAuditInsert();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var operationId = Guid.NewGuid();
        var pending = CreateCommand(gate).ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId, timeout.Token);
        Guid restoreId;
        try
        {
            await gate.Reached.Task.WaitAsync(timeout.Token);
            restoreId = (await TryRestoreAsync(kind, seed.TargetId, original.Id, timeout.Token)).ShouldNotBeNull();
        }
        finally
        {
            gate.Resume.TrySetResult();
        }

        (await pending).ShouldBe(OwnerDeleteContentResult.NoContent);
        await using var verify = database.CreateContext();
        var history = await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.TargetId).ToListAsync();
        history.Count.ShouldBe(3);
        history.Single(e => e.Id == restoreId).RestoresDeletionEventId.ShouldBe(original.Id);
        var deletion = history.Single(e => e.OperationId == operationId);
        deletion.ActorType.ShouldBe(ContentDeletionActorType.User);
        var target = await TargetAsync(verify, kind, seed.TargetId);
        target.IsDeleted.ShouldBeTrue();
        target.CurrentDeletionEventId.ShouldBe(deletion.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_WhenOwnerCommitsFirst_StaleRestoreCannotClearUserDecision(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var original = await HideAsync(kind, seed.TargetId, ContentDeletionActorType.Admin);
        await using var restoreReader = database.CreateContext();
        var stale = await TargetAsync(restoreReader, kind, seed.TargetId);
        stale.CurrentDeletionEventId.ShouldBe(original.Id);
        var operationId = Guid.NewGuid();

        (await CreateCommand().ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.NoContent);
        (await TryRestoreAsync(kind, seed.TargetId, stale.CurrentDeletionEventId!.Value)).ShouldBeNull();

        await using var verify = database.CreateContext();
        var history = await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.TargetId).ToListAsync();
        history.Count.ShouldBe(2);
        var ownerEvent = history.Single(e => e.OperationId == operationId);
        ownerEvent.ActorType.ShouldBe(ContentDeletionActorType.User);
        var target = await TargetAsync(verify, kind, seed.TargetId);
        target.IsDeleted.ShouldBeTrue();
        target.CurrentDeletionEventId.ShouldBe(ownerEvent.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    public async Task OwnerDelete_ConcurrentOwnerDecisionsLeaveOneEvent(ContentDeletionTargetKind kind, bool sameOperation)
    {
        var seed = await SeedAsync(kind);
        var firstOperation = Guid.NewGuid();
        var secondOperation = sameOperation ? firstOperation : Guid.NewGuid();
        var gate = new PauseBeforeAuditInsert();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var pending = CreateCommand(gate).ExecuteAsync(kind, seed.TargetId, seed.UserId, firstOperation, timeout.Token);
        try
        {
            await gate.Reached.Task.WaitAsync(timeout.Token);
            (await CreateCommand().ExecuteAsync(kind, seed.TargetId, seed.UserId, secondOperation, timeout.Token))
                .ShouldBe(OwnerDeleteContentResult.NoContent);
        }
        finally
        {
            gate.Resume.TrySetResult();
        }

        (await pending).ShouldBe(OwnerDeleteContentResult.NoContent);
        await using var verify = database.CreateContext();
        var deletion = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.TargetId);
        deletion.OperationId.ShouldBe(secondOperation);
        (await TargetAsync(verify, kind, seed.TargetId)).CurrentDeletionEventId.ShouldBe(deletion.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_VerifiesAnAmbiguousCommitWithoutRepeatingTheWrite(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var operationId = Guid.NewGuid();
        var lostAck = new LoseCommitAcknowledgment();
        // A provider with no remaining retries must still be able to verify the real commit.
        var command = new OwnerDeleteContentCommand(new TestContextFactory(database.ConnectionString, [lostAck], 0));

        (await command.ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId))
            .ShouldBe(OwnerDeleteContentResult.NoContent);

        lostAck.CommitCount.ShouldBe(1);
        await using var verify = database.CreateContext();
        var deletion = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.TargetId);
        deletion.OperationId.ShouldBe(operationId);
        (await TargetAsync(verify, kind, seed.TargetId)).CurrentDeletionEventId.ShouldBe(deletion.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_CommitFailureRollsBackProjectionAndAudit(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var operationId = Guid.NewGuid();
        var reject = new RejectCommit();

        var failure = await Should.ThrowAsync<InvalidOperationException>(() =>
            CreateCommand(reject).ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId));

        failure.ShouldBeSameAs(reject.Failure);
        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, seed.TargetId);
        target.IsDeleted.ShouldBeFalse();
        target.CurrentDeletionEventId.ShouldBeNull();
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.OperationId == operationId)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task OwnerDelete_WhenAuthorChangesAfterRead_DoesNotCommitStaleAuthorization(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var newAuthor = await SeedAsync(kind);
        var gate = new PauseBeforeAuditInsert();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var operationId = Guid.NewGuid();
        var pending = CreateCommand(gate).ExecuteAsync(kind, seed.TargetId, seed.UserId, operationId, timeout.Token);
        try
        {
            await gate.Reached.Task.WaitAsync(timeout.Token);
            await using var competitor = database.CreateContext();
            if (kind == ContentDeletionTargetKind.Post)
            {
                (await competitor.Posts.Where(p => p.Id == seed.TargetId)
                    .ExecuteUpdateAsync(s => s.SetProperty(p => p.AuthorId, newAuthor.ProfileId), timeout.Token)).ShouldBe(1);
            }
            else
            {
                (await competitor.Comments.Where(c => c.Id == seed.TargetId)
                    .ExecuteUpdateAsync(s => s.SetProperty(c => c.AuthorId, newAuthor.ProfileId), timeout.Token)).ShouldBe(1);
            }
        }
        finally
        {
            gate.Resume.TrySetResult();
        }

        (await pending).ShouldBe(OwnerDeleteContentResult.Forbidden);
        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.TargetId)).IsDeleted.ShouldBeFalse();
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.TargetId == seed.TargetId)).ShouldBeFalse();
    }

    private async Task<ContentDeletionAuditEvent> HideAsync(ContentDeletionTargetKind kind, string targetId,
        ContentDeletionActorType? actor)
    {
        await using var db = database.CreateContext();
        await using var transaction = await db.Database.BeginTransactionAsync();
        var deletion = new ContentDeletionAuditEvent
        {
            Id = Guid.NewGuid(), OperationId = Guid.NewGuid(), TargetKind = kind, TargetId = targetId,
            Action = actor is null ? ContentDeletionAction.LegacyUnknown : ContentDeletionAction.Delete,
            ActorType = actor, ActorId = actor is null ? null : "fixture-moderator",
            OccurredAt = actor is null ? null : OriginalEdit, Reason = actor is null ? null : "fixture-reason"
        };
        db.ContentDeletionAuditEvents.Add(deletion);
        await db.SaveChangesAsync();
        var target = await TargetAsync(db, kind, targetId);
        target.IsDeleted = true;
        target.DeletedAt = deletion.OccurredAt;
        target.DeletedBy = actor;
        target.DeletedByActorId = deletion.ActorId;
        target.DeletionReason = deletion.Reason;
        target.CurrentDeletionEventId = actor is null ? null : deletion.Id;
        // A legacy (unknown) hide has no current event, which the database now only accepts from a fixture seed.
        await (actor is null ? LegacyVisibility.WriteAsync(db, () => db.SaveChangesAsync()) : db.SaveChangesAsync());
        await transaction.CommitAsync();
        return deletion;
    }

    // Fixture-only guarded write to model a competing restore before the application restore command exists.
    private async Task<Guid?> TryRestoreAsync(ContentDeletionTargetKind kind, string targetId, Guid observedDeletion,
        CancellationToken ct = default)
    {
        await using var db = database.CreateContext();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        // Like the restore command: the restore event first, so the database accepts clearing this exact deletion.
        var restore = new ContentDeletionAuditEvent
        {
            Id = Guid.NewGuid(), OperationId = Guid.NewGuid(), TargetKind = kind, TargetId = targetId,
            Action = ContentDeletionAction.Restore, ActorType = ContentDeletionActorType.Admin,
            ActorId = "fixture-admin", OccurredAt = DateTime.UtcNow, RestoresDeletionEventId = observedDeletion
        };
        db.ContentDeletionAuditEvents.Add(restore);
        await db.SaveChangesAsync(ct);
        var changed = kind == ContentDeletionTargetKind.Post
            ? await RestoreProjectionAsync(db.Posts, targetId, observedDeletion, ct)
            : await RestoreProjectionAsync(db.Comments, targetId, observedDeletion, ct);
        if (changed == 0)
        {
            return null; // Disposing the uncommitted transaction discards the restore event.
        }

        await transaction.CommitAsync(ct);
        return restore.Id;
    }

    private static Task<int> RestoreProjectionAsync<T>(DbSet<T> targets, string id, Guid deletion, CancellationToken ct)
        where T : BaseModel, IContentWithDeletionAudit => targets.IgnoreQueryFilters()
        .Where(c => c.Id == id && c.IsDeleted && c.CurrentDeletionEventId == deletion &&
            (c.DeletedBy == ContentDeletionActorType.Ai || c.DeletedBy == ContentDeletionActorType.Admin))
        .ExecuteUpdateAsync(s => s.SetProperty(c => c.IsDeleted, false)
            .SetProperty(c => c.DeletedAt, (DateTime?)null)
            .SetProperty(c => c.DeletedBy, (ContentDeletionActorType?)null)
            .SetProperty(c => c.DeletedByActorId, (string?)null)
            .SetProperty(c => c.DeletionReason, (string?)null)
            .SetProperty(c => c.CurrentDeletionEventId, (Guid?)null), ct);

    private async Task<Seed> SeedAsync(ContentDeletionTargetKind kind, bool onJob = false)
    {
        await using var db = database.CreateContext();
        var user = NewUser();
        var profile = new Profile
        {
            User = user, Email = user.Email, Username = user.Username,
            FirstName = user.FirstName, LastName = user.LastName
        };
        var post = new Post
        {
            Author = profile, AuthorId = profile.Id, Title = "title", Content = "original body",
            UpdatedAt = OriginalEdit, LastModified = OriginalStamp
        };
        var comment = new Comment
        {
            Author = profile, AuthorId = profile.Id, Post = post, Content = "original body",
            UpdatedAt = OriginalEdit, LastModified = OriginalStamp
        };
        var child = new Comment { Author = profile, AuthorId = profile.Id, Post = post, Content = "descendant" };
        if (onJob)
        {
            var job = new JobPosting
            {
                Author = profile, AuthorId = profile.Id, Title = "job", Content = "description", Budget = 1,
                Area = "Remote"
            };
            comment.Post = child.Post = null;
            comment.JobPosting = child.JobPosting = job;
        }

        if (kind == ContentDeletionTargetKind.Comment)
        {
            child.ParentComment = comment;
        }

        db.AddRange(comment, child);
        await db.SaveChangesAsync();

        // Post.LastModified is store-generated in the EF model; set a non-null value in the database explicitly.
        if (kind == ContentDeletionTargetKind.Post)
        {
            await db.Posts.Where(p => p.Id == post.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.LastModified, OriginalStamp));
        }

        var createdAt = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.Where(p => p.Id == post.Id).Select(p => p.CreatedAt).SingleAsync()
            : await db.Comments.Where(c => c.Id == comment.Id).Select(c => c.CreatedAt).SingleAsync();
        return new Seed(user.Id, profile.Id, kind == ContentDeletionTargetKind.Post ? post.Id : comment.Id,
            child.Id, createdAt);
    }

    private async Task SeedDependentsAsync(ContentDeletionTargetKind kind, Seed seed)
    {
        await using var db = database.CreateContext();
        if (kind == ContentDeletionTargetKind.Post)
        {
            db.AddRange(
                new PostTag
                {
                    PostId = seed.TargetId,
                    Tag = new Tag { Id = seed.TargetId, EnglishName = seed.TargetId, Description = "tag" }
                },
                new PostVote { PostId = seed.TargetId, ProfileId = seed.ProfileId, IsUpvote = true },
                new PostMedia { PostId = seed.TargetId, Name = "photo", Type = "image/png", Key = seed.TargetId });
        }
        else
        {
            db.AddRange(
                new CommentVote { CommentId = seed.TargetId, ProfileId = seed.ProfileId, IsUpvote = true },
                new CommentMedia { CommentId = seed.TargetId, Name = "photo", Type = "image/png", Key = seed.TargetId });
        }

        await db.SaveChangesAsync();
    }

    private static User NewUser()
    {
        var key = Guid.NewGuid().ToString("N");
        return new User
        {
            Email = $"{key}@example.test", Username = key, ProviderId = $"provider-{key}",
            FirstName = "Test", LastName = "Owner"
        };
    }

    private static async Task<IContentWithDeletionAudit> TargetAsync(
        ExpertBridgeDbContext db, ContentDeletionTargetKind kind, string targetId)
        => kind == ContentDeletionTargetKind.Post
            ? await db.Posts.IgnoreQueryFilters().SingleAsync(p => p.Id == targetId)
            : await db.Comments.IgnoreQueryFilters().SingleAsync(c => c.Id == targetId);

    private sealed record Seed(string UserId, string ProfileId, string TargetId, string ChildId, DateTime? CreatedAt);

    private OwnerDeleteContentCommand CreateCommand(params IInterceptor[] interceptors) =>
        new(new TestContextFactory(database.ConnectionString, interceptors));

    private sealed class TestContextFactory(string connectionString, IInterceptor[] interceptors, int retries = 5)
        : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => new(new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(connectionString, o => o.UseVector().EnableRetryOnFailure(retries))
            .AddInterceptors(new SoftDeleteInterceptor()).AddInterceptors(interceptors).Options);
    }

    private sealed class PauseBeforeAuditInsert : SaveChangesInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData,
            InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (Reached.TrySetResult())
            {
                await Resume.Task.WaitAsync(cancellationToken);
            }

            return result;
        }
    }

    private sealed class LoseCommitAcknowledgment : DbTransactionInterceptor
    {
        public int CommitCount { get; private set; }

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default)
        {
            CommitCount++;
            throw new NpgsqlException("Fixture: acknowledgment lost after PostgreSQL committed.", new IOException());
        }
    }

    private sealed class RejectCommit : DbTransactionInterceptor
    {
        public InvalidOperationException Failure { get; } = new("Fixture: transaction did not commit.");

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
            => throw Failure;
    }
}

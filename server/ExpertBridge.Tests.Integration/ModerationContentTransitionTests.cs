// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Data.Common;
using ExpertBridge.Application.Services;
using ExpertBridge.Contract.Responses;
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
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Npgsql;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed partial class ModerationContentTransitionTests
{
    private readonly PostgresFixture database;

    public ModerationContentTransitionTests(PostgresFixture database) => this.database = database;

    private static readonly DateTime OriginalEdit = new(2025, 1, 2, 3, 4, 5, DateTimeKind.Utc);
    private static readonly DateTime OriginalStamp = OriginalEdit.AddHours(1);
    private static readonly TrustedModerationActor Ai = TrustedModerationActor.FromConfiguredAi("fixture-system");
    private static readonly TrustedModerationActor Admin = TrustedModerationActor.FromAuthorizedAdmin("fixture-admin");

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task NegativeAiDecisionCommitsReportFlagsHideAndIntentOnce(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var command = Command();
        var expires = DateTimeOffset.UtcNow.AddMinutes(2);
        var scores = new InappropriateLanguageDetectionResponse { Toxicity = .9 };
        var first = await command.ApplyAiDecisionAsync(kind, seed.Id, generation, expires, Ai, true, scores);
        first.Status.ShouldBe(ModerationContentStatus.Applied);
        (await command.ApplyAiDecisionAsync(kind, seed.Id, generation, expires, Ai, true, scores)).Status
            .ShouldBe(ModerationContentStatus.Replayed);

        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, seed.Id);
        var report = await verify.ModerationReports.Where(r => r.ContentId == seed.Id).ToArrayAsync();
        report.Length.ShouldBe(1);
        report[0].IsNegative.ShouldBeTrue();
        report[0].AuthorId.ShouldBe(seed.ProfileId);
        report[0].Toxicity.ShouldBe(.9);
        var receipt = await verify.AiModerationDecisions.SingleAsync(d => d.TargetId == seed.Id);
        receipt.Generation.ShouldBe(generation);
        receipt.ReportId.ShouldBe(report[0].Id);
        receipt.DeletionEventId.ShouldBe(first.EventId);
        receipt.CleanFollowUpPending.ShouldBeFalse();
        target.IsDeleted.ShouldBeTrue();
        target.CurrentDeletionEventId.ShouldBe(first.EventId);
        ((target as Post)?.IsProcessed ?? ((Comment)target).IsProcessed).ShouldBeTrue();
        ((target as Post)?.IsSafeContent ?? ((Comment)target).IsSafeContent).ShouldBeFalse();
        (await verify.ContentDeletionAuditEvents.CountAsync(a => a.TargetId == seed.Id)).ShouldBe(1);
        (await verify.ModerationTransitionIntents.CountAsync(i => i.AuditEventId == first.EventId)).ShouldBe(1);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task EditReturnsItsOwnGenerationAndInvalidatesPreviousModeration(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        await using var saved = database.CreateContext();
        if (kind == ContentDeletionTargetKind.Post)
        {
            await saved.Posts.Where(p => p.Id == seed.Id).ExecuteUpdateAsync(set => set
                .SetProperty(p => p.IsSafeContent, true).SetProperty(p => p.IsProcessed, true)
                .SetProperty(p => p.IsTagged, true));
        }
        else
        {
            await saved.Comments.Where(c => c.Id == seed.Id).ExecuteUpdateAsync(set => set
                .SetProperty(c => c.IsSafeContent, true).SetProperty(c => c.IsProcessed, true));
        }
        var first = await TargetAsync(saved, kind, seed.Id);
        saved.Attach(first);
        switch (first)
        {
            case Post post: post.Title = "first edit"; break;
            case Comment comment: comment.Content = "first edit"; break;
            default: throw new InvalidOperationException("Expected a post or comment test fixture.");
        }
        var initial = first.ModerationGeneration;
        await saved.SaveChangesAsync();
        await EditAsync(kind, seed.Id); // Commits before the first publisher could inspect the current database row.
        first.ModerationGeneration.ShouldBe(initial + 1);
        await using var verify = database.CreateContext();
        var current = await TargetAsync(verify, kind, seed.Id);
        current.ModerationGeneration.ShouldBe(initial + 2);
        if (current is Post p)
        {
            p.IsProcessed.ShouldBeFalse();
            p.IsSafeContent.ShouldBeFalse();
            p.IsTagged.ShouldBeFalse();
        }
        else if (current is Comment c)
        {
            c.IsProcessed.ShouldBeFalse();
            c.IsSafeContent.ShouldBeFalse();
        }
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task RestoreCannotPublishContentEditedBehindTheCurrentDeletion(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var deletion = await DeleteAsync(kind, seed.Id);
        await EditAsync(kind, seed.Id);

        (await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", Guid.NewGuid()))
            .Status.ShouldBe(ModerationContentStatus.StaleDeletion);
        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(deletion);
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == deletion)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task OwnerDecisionWinsAgainstRestoreInBothCommitOrders(ContentDeletionTargetKind kind, bool restoreFirst)
    {
        var seed = await SeedAsync(kind);
        var deletion = await DeleteAsync(kind, seed.Id);
        var ownerOperation = Guid.NewGuid();
        var restoreOperation = Guid.NewGuid();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        ModerationContentResult restored;
        if (restoreFirst)
        {
            var barrier = new PauseBeforeSave();
            var owner = new OwnerDeleteContentCommand(new TestContextFactory(database.ConnectionString, [barrier]));
            var pending = owner.ExecuteAsync(kind, seed.Id, seed.UserId, ownerOperation, ct);
            try
            {
                await barrier.Reached.Task.WaitAsync(ct);
                restored = await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", restoreOperation, ct);
            }
            finally
            {
                barrier.Resume.TrySetResult();
                (await pending).ShouldBe(OwnerDeleteContentResult.NoContent);
            }
            restored.Status.ShouldBe(ModerationContentStatus.Applied);
        }
        else
        {
            var barrier = new BeforeTargetLock(pause: true);
            var pending = Command(interceptors: [barrier]).RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", restoreOperation, ct);
            try
            {
                await barrier.Reached.Task.WaitAsync(ct);
                var owner = new OwnerDeleteContentCommand(new TestContextFactory(database.ConnectionString));
                (await owner.ExecuteAsync(kind, seed.Id, seed.UserId, ownerOperation, ct)).ShouldBe(OwnerDeleteContentResult.NoContent);
            }
            finally
            {
                barrier.Resume.TrySetResult();
                restored = await pending;
            }
            restored.Status.ShouldBe(ModerationContentStatus.NotRestorable);
        }

        await using var verify = database.CreateContext();
        var history = await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.Id).ToListAsync();
        history.Count.ShouldBe(restoreFirst ? 3 : 2);
        var ownerEvent = history.Single(e => e.OperationId == ownerOperation);
        ownerEvent.ActorType.ShouldBe(ContentDeletionActorType.User);
        var current = await TargetAsync(verify, kind, seed.Id);
        current.IsDeleted.ShouldBeTrue();
        current.CurrentDeletionEventId.ShouldBe(ownerEvent.Id);
        history.Count(e => e.RestoresDeletionEventId == deletion).ShouldBe(restoreFirst ? 1 : 0);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task PendingModerationDeleteCannotReplaceCommittedOwnerDeletion(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var barrier = new BeforeTargetLock(pause: true);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var pending = AiHideAsync(Command(interceptors: [barrier]), kind, seed.Id, generation, timeout.Token);
        try
        {
            await barrier.Reached.Task.WaitAsync(timeout.Token);
            var owner = new OwnerDeleteContentCommand(new TestContextFactory(database.ConnectionString));
            (await owner.ExecuteAsync(kind, seed.Id, seed.UserId, Guid.NewGuid(), timeout.Token))
                .ShouldBe(OwnerDeleteContentResult.NoContent);
        }
        finally
        {
            barrier.Resume.TrySetResult();
            (await pending).Status.ShouldBe(ModerationContentStatus.AlreadyDeleted);
        }
        await using var verify = database.CreateContext();
        var e = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.Id);
        e.ActorType.ShouldBe(ContentDeletionActorType.User);
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(e.Id);
        (await verify.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == e.Id)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task ConcurrentRestoresCommitOnce(ContentDeletionTargetKind kind, bool sameOperation)
    {
        var seed = await SeedAsync(kind);
        var deletion = await DeleteAsync(kind, seed.Id);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        var firstOperation = Guid.NewGuid();
        var gate = new PauseMediaGate();
        var barrier = new BeforeTargetLock();
        var winner = Command(gate).RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", firstOperation, ct);
        Task<ModerationContentResult>? loser = null;
        try
        {
            await gate.Reached.Task.WaitAsync(ct);
            loser = Command(interceptors: [barrier]).RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed",
                sameOperation ? firstOperation : Guid.NewGuid(), ct);
            await barrier.Reached.Task.WaitAsync(ct);
        }
        finally
        {
            gate.Resume.TrySetResult();
        }
        var applied = await winner;
        applied.Status.ShouldBe(ModerationContentStatus.Applied);
        var competing = await loser.ShouldNotBeNull();
        competing.ShouldBe(sameOperation
            ? new ModerationContentResult(ModerationContentStatus.Replayed, applied.EventId)
            : new ModerationContentResult(ModerationContentStatus.StaleDeletion));

        await using var verify = database.CreateContext();
        var restore = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.RestoresDeletionEventId == deletion);
        applied.EventId.ShouldBe(restore.Id);
        (await verify.ModerationTransitionIntents.CountAsync(i => i.AuditEventId == restore.Id)).ShouldBe(1);
        (await TargetAsync(verify, kind, seed.Id)).IsDeleted.ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task ConcurrentDecisionsForTheSameGenerationCommitOnce(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
        var pause = new PauseBeforeSave();
        var barrier = new BeforeTargetLock();
        var winner = AiHideAsync(Command(interceptors: [pause]), kind, seed.Id, generation, ct);
        Task<ModerationContentResult>? loser = null;
        try
        {
            await pause.Reached.Task.WaitAsync(ct);
            loser = AdminHideAsync(Command(interceptors: [barrier]), kind, seed.Id, generation, ct: ct);
            await barrier.Reached.Task.WaitAsync(ct);
        }
        finally
        {
            pause.Resume.TrySetResult();
        }
        var applied = await winner;
        applied.Status.ShouldBe(ModerationContentStatus.Applied);
        (await loser.ShouldNotBeNull()).Status.ShouldBe(ModerationContentStatus.AlreadyDeleted);
        await using var verify = database.CreateContext();
        var audit = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.Id);
        applied.EventId.ShouldBe(audit.Id);
        (await verify.ModerationTransitionIntents.CountAsync(i => i.AuditEventId == audit.Id)).ShouldBe(1);
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(audit.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task TransitionFailureBeforeCommitRollsBackProjectionAndAllRecords(ContentDeletionTargetKind kind, bool restore)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var original = restore ? await DeleteAsync(kind, seed.Id) : (Guid?)null;
        var interceptor = new RejectCommit();
        var command = Command(interceptors: [interceptor]);
        var operation = Guid.NewGuid();
        var failure = await Should.ThrowAsync<InvalidOperationException>(() => restore
            ? command.RestoreAsync(kind, seed.Id, original!.Value, Admin, "reviewed", operation)
            : AdminHideAsync(command, kind, seed.Id, generation, operation));
        failure.ShouldBeSameAs(interceptor.Failure);
        var attempted = interceptor.AuditEventId.ShouldNotBeNull();

        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, seed.Id);
        target.IsDeleted.ShouldBe(restore);
        target.CurrentDeletionEventId.ShouldBe(original);
        target.ModerationGeneration.ShouldBe(generation);
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.OperationId == operation)).ShouldBeFalse();
        (await verify.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == attempted)).ShouldBeFalse();
        (await verify.ContentDeletionMediaManifests.AnyAsync(m => m.DeletionEventId == attempted)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task AmbiguousActualCommitIsVerifiedWithoutASecondWrite(ContentDeletionTargetKind kind, bool restore)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var deletion = restore ? await DeleteAsync(kind, seed.Id) : (Guid?)null;
        var interceptor = new LoseCommitAcknowledgment();
        var command = new ModerationContentCommand(new TestContextFactory(database.ConnectionString, [interceptor], 0), new TestMediaGate());
        var operation = Guid.NewGuid();
        var result = restore
            ? await command.RestoreAsync(kind, seed.Id, deletion!.Value, Admin, "reviewed", operation)
            : await AdminHideAsync(command, kind, seed.Id, generation, operation);
        result.Status.ShouldBe(ModerationContentStatus.Applied);
        interceptor.CommitCount.ShouldBe(1);
        await using var verify = database.CreateContext();
        var audit = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.OperationId == operation);
        result.EventId.ShouldBe(audit.Id);
        (await verify.ModerationTransitionIntents.CountAsync(i => i.AuditEventId == audit.Id)).ShouldBe(1);
        var target = await TargetAsync(verify, kind, seed.Id);
        target.IsDeleted.ShouldBe(!restore);
        target.CurrentDeletionEventId.ShouldBe(restore ? null : audit.Id);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task ReplaysOnlyTheMatchingOperationAndRejectsOlderCycles(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var command = Command();
        var generation = await ReadGenerationAsync(kind, seed.Id);
        await EditAsync(kind, seed.Id);
        (await AiHideAsync(command, kind, seed.Id, generation))
            .Status.ShouldBe(ModerationContentStatus.StaleGeneration);
        var first = await AiHideAsync(command, kind, seed.Id, ++generation);
        first.Status.ShouldBe(ModerationContentStatus.Applied);
        var firstDeletion = first.EventId.ShouldNotBeNull();
        (await AiHideAsync(command, kind, seed.Id, generation))
            .ShouldBe(new ModerationContentResult(ModerationContentStatus.Replayed, firstDeletion));
        (await command.ApplyAiDecisionAsync(kind, seed.Id, generation, DateTimeOffset.UtcNow.AddMinutes(2), Ai, false, new()))
            .Status.ShouldBe(ModerationContentStatus.OperationConflict);
        (await AdminHideAsync(command, kind, seed.Id, generation))
            .Status.ShouldBe(ModerationContentStatus.AlreadyDeleted);

        var restoreOperation = Guid.NewGuid();
        (await command.RestoreAsync(kind, seed.Id, Guid.NewGuid(), Admin, "reviewed", Guid.NewGuid()))
            .Status.ShouldBe(ModerationContentStatus.StaleDeletion);
        var restored = await command.RestoreAsync(kind, seed.Id, firstDeletion, Admin, "reviewed", restoreOperation);
        restored.Status.ShouldBe(ModerationContentStatus.Applied);
        (await AiHideAsync(command, kind, seed.Id, generation))
            .Status.ShouldBe(ModerationContentStatus.StaleGeneration);
        (await AdminHideAsync(command, kind, seed.Id, generation))
            .Status.ShouldBe(ModerationContentStatus.StaleGeneration);
        await EditAsync(kind, seed.Id);
        (await command.RestoreAsync(kind, seed.Id, firstDeletion, Admin, "reviewed", restoreOperation))
            .ShouldBe(new ModerationContentResult(ModerationContentStatus.Replayed, restored.EventId));

        var second = await DeleteAsync(kind, seed.Id);
        (await command.RestoreAsync(kind, seed.Id, firstDeletion, Admin, "reviewed", restoreOperation))
            .Status.ShouldBe(ModerationContentStatus.StaleDeletion);
        (await command.RestoreAsync(kind, seed.Id, second, Admin, "reviewed", Guid.NewGuid()))
            .Status.ShouldBe(ModerationContentStatus.Applied);
        (await command.RestoreAsync(kind, seed.Id, firstDeletion, Admin, "reviewed", restoreOperation))
            .Status.ShouldBe(ModerationContentStatus.StaleDeletion);

        await using var verify = database.CreateContext();
        var history = await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.Id).ToListAsync();
        history.Count.ShouldBe(4);
        (await verify.ModerationTransitionIntents.CountAsync(i => history.Select(e => e.Id).Contains(i.AuditEventId))).ShouldBe(4);
        (await verify.ContentDeletionMediaManifests.CountAsync(m => m.DeletionEventId == firstDeletion || m.DeletionEventId == second)).ShouldBe(2);
        (await TargetAsync(verify, kind, seed.Id)).IsDeleted.ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    public async Task RestoreNeverClearsOwnerOrLegacyDeletion(ContentDeletionTargetKind kind, bool owner)
    {
        var seed = await SeedAsync(kind);
        var factory = new TestContextFactory(database.ConnectionString);
        Guid deletion;
        if (owner)
        {
            var operation = Guid.NewGuid();
            (await new OwnerDeleteContentCommand(factory).ExecuteAsync(kind, seed.Id, seed.UserId, operation))
                .ShouldBe(OwnerDeleteContentResult.NoContent);
            await using var read = database.CreateContext();
            deletion = (await read.ContentDeletionAuditEvents.SingleAsync(e => e.OperationId == operation)).Id;
        }
        else
        {
            await using var db = database.CreateContext();
            deletion = Guid.NewGuid();
            db.ContentDeletionAuditEvents.Add(new ContentDeletionAuditEvent
            {
                Id = deletion, OperationId = Guid.NewGuid(), TargetKind = kind, TargetId = seed.Id,
                Action = ContentDeletionAction.LegacyUnknown
            });
            await db.SaveChangesAsync();
            if (kind == ContentDeletionTargetKind.Post)
            {
                await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, seed.Id);
            }
            else
            {
                await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Comment, seed.Id);
            }
        }

        (await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", Guid.NewGuid()))
            .Status.ShouldBe(ModerationContentStatus.NotRestorable);
        (await AiHideAsync(Command(), kind, seed.Id, await ReadGenerationAsync(kind, seed.Id)))
            .Status.ShouldBe(ModerationContentStatus.AlreadyDeleted);
        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.Id)).IsDeleted.ShouldBeTrue();
        (await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.Id)).Id.ShouldBe(deletion);
        (await verify.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == deletion)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task AiActorCannotRestoreAnEligibleDeletion(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var deletion = await DeleteAsync(kind, seed.Id);
        (await Command().RestoreAsync(kind, seed.Id, deletion, Ai, "reviewed", Guid.NewGuid()))
            .Status.ShouldBe(ModerationContentStatus.UnauthorizedActor);
        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(deletion);
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == deletion)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, true)]
    [InlineData(ContentDeletionTargetKind.Comment, false)]
    public async Task RestoreRequiresAnActiveAuthor(ContentDeletionTargetKind kind, bool account)
    {
        var seed = await SeedAsync(kind);
        var deletion = await DeleteAsync(kind, seed.Id);
        await using var db = database.CreateContext();
        if (account)
        {
            await db.Users.Where(u => u.Id == seed.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.IsDeleted, true));
        }
        else
        {
            await db.Profiles.Where(p => p.Id == seed.ProfileId).ExecuteUpdateAsync(s => s.SetProperty(p => p.IsDeleted, true));
        }
        (await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", Guid.NewGuid()))
            .Status.ShouldBe(ModerationContentStatus.AuthorUnavailable);
        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(deletion);
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == deletion)).ShouldBeFalse();
    }

    [Theory]
    [InlineData("post-author", false, true)]
    [InlineData("comment-author", false, false)]
    [InlineData("thread-author", false, true)]
    [InlineData("thread-author", true, false)]
    [InlineData("ancestor-author", false, false)]
    [InlineData("ancestor-author", true, true)]
    public async Task VisibilityRestoreRejectsBannedAuthors(string dependency, bool onJob, bool banAccount)
    {
        var kind = dependency == "post-author" ? ContentDeletionTargetKind.Post : ContentDeletionTargetKind.Comment;
        var seed = await SeedAsync(kind, onJob);
        var banned = dependency is "post-author" or "comment-author" ? seed : await SeedAsync(kind);
        await using var updates = database.CreateContext();
        if (dependency == "ancestor-author")
        {
            (await updates.Comments.Where(c => c.Id == seed.GrandparentId)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.AuthorId, banned.ProfileId))).ShouldBe(1);
        }
        if (dependency == "thread-author")
        {
            var affected = onJob ? await updates.JobPostings.Where(j => j.Id == seed.JobId)
                .ExecuteUpdateAsync(s => s.SetProperty(j => j.AuthorId, banned.ProfileId))
                : await updates.Posts.Where(p => p.Id == seed.PostId)
                    .ExecuteUpdateAsync(s => s.SetProperty(p => p.AuthorId, banned.ProfileId));
            affected.ShouldBe(1);
        }
        var deletion = await DeleteAsync(kind, seed.Id);
        var bannedRows = banAccount ? await updates.Users.Where(u => u.Id == banned.UserId)
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IsBanned, true))
            : await updates.Profiles.Where(p => p.Id == banned.ProfileId)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true));
        bannedRows.ShouldBe(1);
        var operation = Guid.NewGuid();

        var result = await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", operation);

        await using var verify = database.CreateContext();
        result.Status.ShouldBe(dependency is "post-author" or "comment-author"
            ? ModerationContentStatus.AuthorUnavailable : ModerationContentStatus.AncestryUnavailable);
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(deletion);
        (await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.Id).Select(e => e.Id).ToListAsync())
            .ShouldBe([deletion]);
        (await verify.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == deletion)).ShouldBeTrue();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false)]
    [InlineData(ContentDeletionTargetKind.Comment, true)]
    public async Task HideCommitsWithoutMediaApprovalButRestoreStillRequiresIt(ContentDeletionTargetKind kind, bool denied)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var command = new ModerationContentCommand(new TestContextFactory(database.ConnectionString),
            denied ? new TestMediaGate(false) : null);
        var hidden = await AiHideAsync(command, kind, seed.Id, generation);
        hidden.Status.ShouldBe(ModerationContentStatus.Applied);
        var deletion = hidden.EventId!.Value;
        var restoreOperation = Guid.NewGuid();
        (await command.RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", restoreOperation))
            .Status.ShouldBe(ModerationContentStatus.MediaUnavailable);
        await using var verify = database.CreateContext();
        var manifest = await verify.ContentDeletionMediaManifests.SingleAsync(m => m.DeletionEventId == deletion);
        manifest.Attachments.ShouldBe("[]");
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(deletion);
        (await verify.ContentDeletionAuditEvents.SingleAsync(e => e.TargetId == seed.Id)).Id.ShouldBe(deletion);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, "lost")]
    [InlineData(ContentDeletionTargetKind.Comment, "changed-key")]
    [InlineData(ContentDeletionTargetKind.Comment, "unknown-manifest")]
    public async Task RestoreCannotRecoverMissingOrMismatchedMedia(ContentDeletionTargetKind kind, string damage)
    {
        var seed = await SeedAsync(kind);
        if (damage != "unknown-manifest")
        {
            await SeedDependentsAsync(kind, seed);
        }
        var deletion = await DeleteAsync(kind, seed.Id);
        await using var db = database.CreateContext();
        switch (damage)
        {
            case "lost":
                await db.PostMedias.Where(m => m.PostId == seed.Id).ExecuteDeleteAsync();
                break;
            case "changed-key":
                await db.CommentMedias.Where(m => m.CommentId == seed.Id).ExecuteUpdateAsync(s => s.SetProperty(m => m.Key, "replaced"));
                break;
            case "unknown-manifest":
                await db.ContentDeletionMediaManifests.Where(m => m.DeletionEventId == deletion).ExecuteDeleteAsync();
                break;
            default:
                throw new ArgumentOutOfRangeException(nameof(damage), damage, "Unsupported media failure scenario.");
        }

        (await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", Guid.NewGuid()))
            .Status.ShouldBe(ModerationContentStatus.MediaUnavailable);
        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(deletion);
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == deletion)).ShouldBeFalse();
    }

    private async Task EditAsync(ContentDeletionTargetKind kind, string id)
    {
        await using var db = database.CreateContext();
        var body = Guid.NewGuid().ToString("N");
        if (kind == ContentDeletionTargetKind.Post)
        {
            (await db.Posts.IgnoreQueryFilters().Where(p => p.Id == id)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.Content, body))).ShouldBe(1);
        }
        else
        {
            (await db.Comments.IgnoreQueryFilters().Where(c => c.Id == id)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.Content, body))).ShouldBe(1);
        }
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, false, false)]
    [InlineData(ContentDeletionTargetKind.Comment, false, true)]
    [InlineData(ContentDeletionTargetKind.Comment, true, false)]
    public async Task AdminRestoresOnlyTheExactEventAndPreservesContent(ContentDeletionTargetKind kind, bool onJob,
        bool hideByAdmin)
    {
        var seed = await SeedAsync(kind, onJob);
        var media = await SeedDependentsAsync(kind, seed);
        await using var before = database.CreateContext();
        var metadata = await ReadMetadataAsync(before, kind, seed.Id);
        var version = await ReadGenerationAsync(kind, seed.Id);
        var deleted = hideByAdmin
            ? await AdminHideAsync(Command(), kind, seed.Id, version)
            : await AiHideAsync(Command(), kind, seed.Id, version);
        var deletion = deleted.EventId.ShouldNotBeNull();
        var restoreOperation = Guid.NewGuid();

        var restored = await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", restoreOperation);
        restored.Status.ShouldBe(ModerationContentStatus.Applied);

        await using var verify = database.CreateContext();
        var target = await TargetAsync(verify, kind, seed.Id);
        target.IsDeleted.ShouldBeFalse();
        target.CurrentDeletionEventId.ShouldBeNull();
        target.DeletedAt.ShouldBeNull();
        target.DeletedBy.ShouldBeNull();
        target.DeletedByActorId.ShouldBeNull();
        target.DeletionReason.ShouldBeNull();
        target.ModerationGeneration.ShouldBe(version + 1);
        var history = await verify.ContentDeletionAuditEvents.Where(e => e.TargetId == seed.Id).ToListAsync();
        history.Count.ShouldBe(2);
        history.Single(e => e.Id == deletion).ActorType.ShouldBe(hideByAdmin ? ContentDeletionActorType.Admin : ContentDeletionActorType.Ai);
        var restore = history.Single(e => e.Id == restored.EventId);
        restore.Action.ShouldBe(ContentDeletionAction.Restore);
        restore.ActorType.ShouldBe(ContentDeletionActorType.Admin);
        restore.ActorId.ShouldBe(Admin.Id);
        restore.OperationId.ShouldBe(restoreOperation);
        restore.RestoresDeletionEventId.ShouldBe(deletion);
        var intent = await verify.ModerationTransitionIntents.SingleAsync(i => i.AuditEventId == restored.EventId);
        intent.RecipientUserId.ShouldBe(seed.UserId);
        await AssertPreservedAsync(verify, kind, seed, media, metadata);
    }

    [Theory]
    [InlineData("post", false)]
    [InlineData("job", true)]
    [InlineData("grandparent", false)]
    [InlineData("grandparent", true)]
    [InlineData("other-thread", false)]
    [InlineData("cycle", true)]
    [InlineData("ancestor-author", false)]
    [InlineData("owning-author", true)]
    public async Task RestoreBlocksInvalidOrHiddenAncestry(string block, bool onJob)
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Comment;
        var seed = await SeedAsync(kind, onJob);
        var deletion = await DeleteAsync(kind, seed.Id);
        await using var updates = database.CreateContext();
        switch (block)
        {
            case "post":
                await LegacyVisibility.HideAsync(updates, ContentDeletionTargetKind.Post, seed.PostId!);
                break;
            case "job":
                await updates.JobPostings.Where(j => j.Id == seed.JobId).ExecuteUpdateAsync(s => s.SetProperty(j => j.IsDeleted, true));
                break;
            case "grandparent":
                await LegacyVisibility.HideAsync(updates, ContentDeletionTargetKind.Comment, seed.GrandparentId!);
                break;
            case "other-thread":
                var other = await SeedAsync(kind);
                await updates.Comments.Where(c => c.Id == seed.ParentId).ExecuteUpdateAsync(s => s.SetProperty(c => c.PostId, other.PostId));
                break;
            case "cycle":
                await updates.Comments.Where(c => c.Id == seed.GrandparentId).ExecuteUpdateAsync(s => s.SetProperty(c => c.ParentCommentId, seed.ParentId));
                break;
            case "ancestor-author":
            case "owning-author":
                var unavailable = await SeedAsync(kind);
                await updates.Users.Where(u => u.Id == unavailable.UserId).ExecuteUpdateAsync(s => s.SetProperty(u => u.IsDeleted, true));
                if (block == "ancestor-author")
                {
                    await updates.Comments.Where(c => c.Id == seed.GrandparentId)
                        .ExecuteUpdateAsync(s => s.SetProperty(c => c.AuthorId, unavailable.ProfileId));
                }
                else
                {
                    await updates.JobPostings.Where(j => j.Id == seed.JobId)
                        .ExecuteUpdateAsync(s => s.SetProperty(j => j.AuthorId, unavailable.ProfileId));
                }
                break;
            default:
                throw new InvalidOperationException();
        }

        var restoreOperation = Guid.NewGuid();
        var result = await Command().RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", restoreOperation);
        result.Status.ShouldBe(ModerationContentStatus.AncestryUnavailable);

        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.Id)).CurrentDeletionEventId.ShouldBe(deletion);
        (await verify.ContentDeletionAuditEvents.AnyAsync(e => e.OperationId == restoreOperation)).ShouldBeFalse();
    }

    private async Task<Guid> DeleteAsync(ContentDeletionTargetKind kind, string target)
    {
        var generation = await ReadGenerationAsync(kind, target);
        var deleted = await AiHideAsync(Command(), kind, target, generation);
        deleted.Status.ShouldBe(ModerationContentStatus.Applied);
        return deleted.EventId.ShouldNotBeNull();
    }

    private static Task<ModerationContentResult> AiHideAsync(ModerationContentCommand command, ContentDeletionTargetKind kind,
        string id, long generation, CancellationToken ct = default) =>
        ModerationTestHides.AiAsync(command, kind, id, generation, Ai, ct);

    private Task<ModerationContentResult> AdminHideAsync(ModerationContentCommand command, ContentDeletionTargetKind kind,
        string id, long generation, Guid? operation = null, TrustedModerationActor? actor = null, CancellationToken ct = default) =>
        ModerationTestHides.AdminAsync(database, command, kind, id, generation, actor ?? Admin, operation, ct);

    [Theory]
    [InlineData("post", false)]
    [InlineData("job", true)]
    [InlineData("grandparent", false)]
    [InlineData("grandparent", true)]
    [InlineData("account", false)]
    [InlineData("manifest", true)]
    public async Task RestoreHoldsEligibilityLocksUntilCommit(string dependency, bool onJob)
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Comment;
        var seed = await SeedAsync(kind, onJob);
        var deletion = await DeleteAsync(kind, seed.Id);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var gate = new PauseMediaGate();
        var pending = Command(gate).RestoreAsync(kind, seed.Id, deletion, Admin, "reviewed", Guid.NewGuid(), timeout.Token);
        try
        {
            await gate.Reached.Task.WaitAsync(timeout.Token);
            await using var connection = new NpgsqlConnection(database.ConnectionString);
            await connection.OpenAsync(timeout.Token);
            // Same conflicting lock as UPDATE, with NOWAIT so the result does not depend on scheduler timing.
            var (table, column, id) = ((string, string, object))(dependency switch
            {
                "post" => ("Posts", "Id", seed.PostId),
                "job" => ("JobPostings", "Id", seed.JobId),
                "grandparent" => ("Comments", "Id", seed.GrandparentId),
                "account" => ("Users", "Id", seed.UserId),
                "manifest" => ("ContentDeletionMediaManifests", "DeletionEventId", (object)deletion),
                _ => throw new InvalidOperationException()
            });
            await using var command = new NpgsqlCommand($"""
                SELECT "{column}" FROM "{table}" WHERE "{column}" = $1 FOR NO KEY UPDATE NOWAIT
                """, connection);
            command.Parameters.Add(new NpgsqlParameter { Value = id });
            var failure = await Should.ThrowAsync<PostgresException>(() => command.ExecuteScalarAsync(timeout.Token));
            failure.SqlState.ShouldBe(PostgresErrorCodes.LockNotAvailable);
        }
        finally
        {
            gate.Resume.TrySetResult();
            (await pending).Status.ShouldBe(ModerationContentStatus.Applied);
        }
        await using var verify = database.CreateContext();
        (await TargetAsync(verify, kind, seed.Id)).IsDeleted.ShouldBeFalse();
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post, ContentDeletionActorType.Ai, false)]
    [InlineData(ContentDeletionTargetKind.Comment, ContentDeletionActorType.Admin, false)]
    [InlineData(ContentDeletionTargetKind.Comment, ContentDeletionActorType.Ai, true)]
    public async Task DeletePersistsAuditManifestAndIntentWithoutChangingContent(ContentDeletionTargetKind kind,
        ContentDeletionActorType actor, bool onJob)
    {
        var seed = await SeedAsync(kind, onJob);
        var media = await SeedDependentsAsync(kind, seed);
        await using var before = database.CreateContext();
        var metadata = await ReadMetadataAsync(before, kind, seed.Id);
        var version = await ReadGenerationAsync(kind, seed.Id);
        var operation = Guid.NewGuid();

        var caller = actor == ContentDeletionActorType.Ai
            ? TrustedModerationActor.FromConfiguredAi("system-or-admin")
            : TrustedModerationActor.FromAuthorizedAdmin("system-or-admin");
        var result = actor == ContentDeletionActorType.Ai
            ? await ModerationTestHides.AiAsync(Command(), kind, seed.Id, version, caller)
            : await AdminHideAsync(Command(), kind, seed.Id, version, operation, caller);
        result.Status.ShouldBe(ModerationContentStatus.Applied);

        await using var verify = database.CreateContext();
        var e = await verify.ContentDeletionAuditEvents.SingleAsync(e => e.Id == result.EventId);
        if (actor == ContentDeletionActorType.Admin)
        {
            e.OperationId.ShouldBe(operation);
        }
        e.TargetKind.ShouldBe(kind);
        e.TargetId.ShouldBe(seed.Id);
        e.Action.ShouldBe(ContentDeletionAction.Delete);
        e.ActorType.ShouldBe(actor);
        e.ActorId.ShouldBe("system-or-admin");
        e.Reason.ShouldBe(actor == ContentDeletionActorType.Ai
            ? "ai.community-guidelines" : ContentDeletionAuditEvent.ManualReportDeletionReasonCode);
        e.OccurredAt!.Value.Kind.ShouldBe(DateTimeKind.Utc);
        var target = await TargetAsync(verify, kind, seed.Id);
        target.IsDeleted.ShouldBeTrue();
        target.DeletedAt.ShouldBe(e.OccurredAt);
        target.DeletedBy.ShouldBe(e.ActorType);
        target.DeletedByActorId.ShouldBe(e.ActorId);
        target.DeletionReason.ShouldBe(e.Reason);
        target.CurrentDeletionEventId.ShouldBe(e.Id);
        target.ModerationGeneration.ShouldBe(version);
        var manifest = await verify.ContentDeletionMediaManifests.SingleAsync(m => m.DeletionEventId == e.Id);
        System.Text.Json.JsonSerializer.Deserialize<ModerationAttachment[]>(manifest.Attachments)
            .ShouldBe([new ModerationAttachment(media, seed.Id)]);
        var intent = await verify.ModerationTransitionIntents.SingleAsync(i => i.AuditEventId == e.Id);
        intent.RecipientUserId.ShouldBe(seed.UserId);
        intent.ObservedGeneration.ShouldBe(version);
        await AssertPreservedAsync(verify, kind, seed, media, metadata);
    }

    private ModerationContentCommand Command(IModerationMediaGate? gate = null, params IInterceptor[] interceptors) =>
        new(new TestContextFactory(database.ConnectionString, interceptors), gate ?? new TestMediaGate(), new TestObjectVerifier());

    private sealed class TestContextFactory(string connectionString, IInterceptor[]? interceptors = null, int retries = 5)
        : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => new(new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(connectionString, o => o.UseVector().EnableRetryOnFailure(retries))
            .AddInterceptors(interceptors ?? []).Options);
    }

    private sealed class BeforeTargetLock(bool pause = false) : DbCommandInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FOR UPDATE", StringComparison.Ordinal) && Reached.TrySetResult() && pause)
            {
                await Resume.Task.WaitAsync(cancellationToken);
            }
            return result;
        }
    }

    private sealed class PauseBeforeSave : SaveChangesInterceptor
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

    private sealed class RejectCommit : DbTransactionInterceptor
    {
        public InvalidOperationException Failure { get; } = new("Fixture: transaction did not commit.");
        public Guid? AuditEventId { get; private set; }

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            AuditEventId = eventData.Context!.ChangeTracker.Entries<ContentDeletionAuditEvent>().Single().Entity.Id;
            throw Failure;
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

    private sealed class TestMediaGate(bool approved = true) : IModerationMediaGate
    {
        public Task<bool> CanTransitionAsync(ExpertBridgeDbContext db, ModerationMediaTransition transition,
            CancellationToken cancellationToken) => Task.FromResult(approved);
    }

    private sealed class TestObjectVerifier : IModerationMediaObjectVerifier
    {
        public Task<bool> AllExistAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken) => Task.FromResult(true);
    }

    private sealed class PauseMediaGate : IModerationMediaGate
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<bool> CanTransitionAsync(ExpertBridgeDbContext db, ModerationMediaTransition transition,
            CancellationToken cancellationToken)
        {
            Reached.TrySetResult();
            await Resume.Task.WaitAsync(cancellationToken);
            return true;
        }
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task TransitionsStampTheInjectedTimeProvider(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var generation = await ReadGenerationAsync(kind, seed.Id);
        var clock = new ModerationTestClock { Now = new DateTimeOffset(2031, 4, 5, 6, 7, 8, TimeSpan.Zero) };
        var command = new ModerationContentCommand(new TestContextFactory(database.ConnectionString), new TestMediaGate(),
            new TestObjectVerifier(), clock);
        var hidden = await command.ApplyAiDecisionAsync(kind, seed.Id, generation, clock.Now.AddMinutes(1), Ai, true, new());
        hidden.Status.ShouldBe(ModerationContentStatus.Applied);
        var hiddenAt = clock.Now.UtcDateTime;
        clock.Now = clock.Now.AddHours(1);
        var restored = await command.RestoreAsync(kind, seed.Id, hidden.EventId!.Value, Admin, "reviewed", Guid.NewGuid());
        restored.Status.ShouldBe(ModerationContentStatus.Applied);

        await using var verify = database.CreateContext();
        (await verify.ContentDeletionAuditEvents.SingleAsync(e => e.Id == hidden.EventId)).OccurredAt.ShouldBe(hiddenAt);
        (await verify.ContentDeletionAuditEvents.SingleAsync(e => e.Id == restored.EventId)).OccurredAt
            .ShouldBe(clock.Now.UtcDateTime);
        (await verify.ModerationReports.SingleAsync(r => r.ContentId == seed.Id)).LastModified.ShouldBe(clock.Now.UtcDateTime);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task GenerationAdvancesForActualEditsButNotBackgroundFlags(ContentDeletionTargetKind kind)
    {
        var seed = await SeedAsync(kind);
        var initial = await ReadGenerationAsync(kind, seed.Id);
        initial.ShouldBeGreaterThan(0);
        await using var updates = database.CreateContext();
        if (kind == ContentDeletionTargetKind.Post)
        {
            await updates.Posts.Where(p => p.Id == seed.Id).ExecuteUpdateAsync(s => s.SetProperty(p => p.IsSafeContent, true));
        }
        else
        {
            await updates.Comments.Where(c => c.Id == seed.Id).ExecuteUpdateAsync(s => s.SetProperty(c => c.IsSafeContent, true));
        }
        (await ReadGenerationAsync(kind, seed.Id)).ShouldBe(initial);

        if (kind == ContentDeletionTargetKind.Post)
        {
            await updates.Posts.Where(p => p.Id == seed.Id).ExecuteUpdateAsync(s => s.SetProperty(p => p.Title, "edited title"));
        }
        else
        {
            var comment = await updates.Comments.SingleAsync(c => c.Id == seed.Id);
            comment.Content = "edited body";
            await updates.SaveChangesAsync();
        }
        (await ReadGenerationAsync(kind, seed.Id)).ShouldBe(initial + 1);
    }

    private async Task<long> ReadGenerationAsync(ContentDeletionTargetKind kind, string id)
    {
        await using var db = database.CreateContext();
        return kind == ContentDeletionTargetKind.Post
            ? await db.Posts.IgnoreQueryFilters().Where(p => p.Id == id).Select(p => p.ModerationGeneration).SingleAsync()
            : await db.Comments.IgnoreQueryFilters().Where(c => c.Id == id).Select(c => c.ModerationGeneration).SingleAsync();
    }

    private async Task<Seed> SeedAsync(ContentDeletionTargetKind kind, bool onJob = false)
    {
        await using var db = database.CreateContext();
        var key = Guid.NewGuid().ToString("N");
        var user = new User
        {
            Email = $"{key}@example.test", Username = key, ProviderId = $"provider-{key}",
            FirstName = "Test", LastName = "Author"
        };
        var profile = new Profile
        {
            User = user, Email = user.Email, Username = user.Username,
            FirstName = user.FirstName, LastName = user.LastName
        };
        var post = new Post
        {
            Author = profile, AuthorId = profile.Id, Title = "title", Content = "original body", UpdatedAt = OriginalEdit
        };
        var job = new JobPosting
        {
            Author = profile, AuthorId = profile.Id, Title = "job", Content = "description", Budget = 1,
            Area = "Remote"
        };
        var parent = new Comment { Author = profile, AuthorId = profile.Id, Content = "ancestor" };
        var reply = new Comment { Author = profile, AuthorId = profile.Id, Content = "parent", ParentComment = parent };
        var comment = new Comment
        {
            Author = profile, AuthorId = profile.Id, Content = "original body", UpdatedAt = OriginalEdit,
            LastModified = OriginalStamp,
            ParentComment = kind == ContentDeletionTargetKind.Comment ? reply : null
        };
        var child = new Comment
        {
            Author = profile, AuthorId = profile.Id, Content = "child",
            ParentComment = kind == ContentDeletionTargetKind.Comment ? comment : null
        };
        foreach (var item in new[] { parent, reply, comment, child })
        {
            item.Post = onJob ? null : post;
            item.JobPosting = onJob ? job : null;
        }
        db.AddRange(comment, child);
        await db.SaveChangesAsync();
        if (kind == ContentDeletionTargetKind.Post)
        {
            await db.Posts.Where(p => p.Id == post.Id).ExecuteUpdateAsync(s => s.SetProperty(p => p.LastModified, OriginalStamp));
        }
        return new Seed(kind == ContentDeletionTargetKind.Post ? post.Id : comment.Id, user.Id, profile.Id,
            post.Id, job.Id, parent.Id, reply.Id, child.Id);
    }

    private async Task<string> SeedDependentsAsync(ContentDeletionTargetKind kind, Seed seed)
    {
        await using var db = database.CreateContext();
        if (kind == ContentDeletionTargetKind.Post)
        {
            var media = new PostMedia { PostId = seed.Id, Name = "photo", Type = "image/png", Key = seed.Id };
            db.AddRange(media, new PostVote { PostId = seed.Id, ProfileId = seed.ProfileId, IsUpvote = true },
                new PostTag
                {
                    PostId = seed.Id, Tag = new Tag { Id = seed.Id, EnglishName = seed.Id, Description = "tag" }
                });
            await db.SaveChangesAsync();
            return media.Id;
        }

        var attachment = new CommentMedia { CommentId = seed.Id, Name = "photo", Type = "image/png", Key = seed.Id };
        db.AddRange(attachment, new CommentVote { CommentId = seed.Id, ProfileId = seed.ProfileId, IsUpvote = true });
        await db.SaveChangesAsync();
        return attachment.Id;
    }

    private static async Task AssertPreservedAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind,
        Seed seed, string mediaId, Metadata metadata)
    {
        (await ReadMetadataAsync(db, kind, seed.Id)).ShouldBe(metadata);
        metadata.AuthorId.ShouldBe(seed.ProfileId);
        metadata.Body.ShouldBe("original body");
        metadata.Updated.ShouldBe(OriginalEdit);
        metadata.Modified.ShouldBe(OriginalStamp);
        var child = await db.Comments.IgnoreQueryFilters().SingleAsync(c => c.Id == seed.ChildId);
        child.IsDeleted.ShouldBeFalse();
        child.CurrentDeletionEventId.ShouldBeNull();
        if (kind == ContentDeletionTargetKind.Post)
        {
            child.PostId.ShouldBe(seed.Id);
            (await db.PostTags.SingleAsync(x => x.PostId == seed.Id)).TagId.ShouldBe(seed.Id);
            (await db.PostVotes.SingleAsync(x => x.PostId == seed.Id)).IsUpvote.ShouldBeTrue();
            (await db.PostMedias.SingleAsync(x => x.PostId == seed.Id)).Id.ShouldBe(mediaId);
        }
        else
        {
            child.ParentCommentId.ShouldBe(seed.Id);
            (await db.CommentVotes.SingleAsync(x => x.CommentId == seed.Id)).IsUpvote.ShouldBeTrue();
            (await db.CommentMedias.SingleAsync(x => x.CommentId == seed.Id)).Id.ShouldBe(mediaId);
        }
    }

    private static async Task<Metadata> ReadMetadataAsync(ExpertBridgeDbContext db, ContentDeletionTargetKind kind, string id)
        => await TargetAsync(db, kind, id) switch
        {
            Post p => new(p.AuthorId, p.Title, p.Content, p.CreatedAt, p.UpdatedAt, p.LastModified),
            Comment c => new(c.AuthorId, null, c.Content, c.CreatedAt, c.UpdatedAt, c.LastModified),
            _ => throw new InvalidOperationException()
        };

    private static async Task<IContentWithDeletionAudit> TargetAsync(ExpertBridgeDbContext db,
        ContentDeletionTargetKind kind, string id) => kind == ContentDeletionTargetKind.Post
        ? await db.Posts.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.Id == id)
        : await db.Comments.IgnoreQueryFilters().AsNoTracking().SingleAsync(c => c.Id == id);

    private sealed record Metadata(string AuthorId, string? Title, string Body, DateTime? Created,
        DateTime? Updated, DateTime? Modified);

    private sealed record Seed(string Id, string UserId, string ProfileId, string PostId, string JobId,
        string GrandparentId, string ParentId, string ChildId);
}

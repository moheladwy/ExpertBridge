// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Data.Common;
using System.Net;
using System.Reflection;
using Amazon.Runtime;
using Amazon.S3;
using Amazon.S3.Model;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Media.CommentMedia;
using ExpertBridge.Core.Entities.Media.MediaGrants;
using ExpertBridge.Core.Entities.Media.PostMedia;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Extensions.AWS;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Quartz;
using Npgsql;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public class ModerationMediaTests(PostgresFixture database)
{
    private static readonly TrustedModerationActor Ai = TrustedModerationActor.FromConfiguredAi("test-ai");
    private static readonly TrustedModerationActor Admin = TrustedModerationActor.FromAuthorizedAdmin("test-admin");

    [Fact]
    public async Task PreviouslyScheduledCleanerDoesNotPurgeWithoutOperatorOptIn()
    {
        var key = Guid.NewGuid().ToString();
        await SeedGrantsAsync(key);
        using var s3 = new FakeS3();

        await ExecuteCleanerAsync(s3, null);

        Assert.Empty(s3.RequestedKeys);
        await using var verify = database.CreateContext();
        Assert.False(await verify.MediaPurgeReservations.AnyAsync(r => r.Key == key));
    }

    [Theory]
    [InlineData("ai", false)]
    [InlineData("admin", true)]
    public async Task HideWithAReservedKeyCommitsAsLostMediaThatCanNeverBeRestored(string actor, bool confirmed)
    {
        var key = Guid.NewGuid().ToString();
        string id;
        await using (var db = database.CreateContext())
        {
            var post = NewPost(NewAuthor());
            db.Add(new PostMedia { Post = post, Key = key, Name = "conflict", Type = "image/png" });
            await db.SaveChangesAsync();
            id = post.Id;
            // Fixture bypasses ReserveAsync's eligibility check to simulate a preexisting inconsistency.
            db.MediaPurgeReservations.Add(new() { Key = key, Bucket = "fake-media", ReservedAt = DateTime.UtcNow,
                ConfirmedAt = confirmed ? DateTime.UtcNow : null });
            await db.SaveChangesAsync();
        }

        var verifier = new FakeObjectVerifier([key]);
        var hidden = await HideAsync(Command(verifier), actor, ContentDeletionTargetKind.Post, id);
        Assert.Equal(ModerationContentStatus.Applied, hidden.Status);
        await using (var verify = database.CreateContext())
        {
            Assert.Equal(hidden.EventId, await verify.Posts.IgnoreQueryFilters().Where(p => p.Id == id && p.IsDeleted)
                .Select(p => p.CurrentDeletionEventId).SingleAsync());
            Assert.True(await verify.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == hidden.EventId));
            // An unknown manifest is the durable "attachment lost" marker; it never protects the reserved key.
            Assert.False(await verify.ContentDeletionMediaManifests.AnyAsync(m => m.DeletionEventId == hidden.EventId));
        }

        if (confirmed)
        {
            // A consistent tombstone has already retired every attachment row using its key.
            await using var db = database.CreateContext();
            await db.PostMedias.Where(m => m.Key == key).ExecuteUpdateAsync(s => s.SetProperty(m => m.IsDeleted, true));
        }
        else
        {
            using var s3 = new FakeS3();
            await CleanAsync(s3);
            Assert.Contains(key, s3.RequestedKeys);
        }

        var operation = Guid.NewGuid();
        Assert.Equal(ModerationContentStatus.MediaUnavailable, (await Command(verifier).RestoreAsync(
            ContentDeletionTargetKind.Post, id, hidden.EventId!.Value, Admin, "reviewed", operation)).Status);
        await using var final = database.CreateContext();
        Assert.False(await final.Posts.AnyAsync(p => p.Id == id));
        Assert.False(await final.ContentDeletionAuditEvents.AnyAsync(e => e.OperationId == operation));
    }

    [Theory]
    [InlineData("ai", "missing", ContentDeletionTargetKind.Post)]
    [InlineData("ai", "no-verifier", ContentDeletionTargetKind.Comment)]
    [InlineData("ai", "thread-busy", ContentDeletionTargetKind.Post)]
    [InlineData("ai", "thread-busy", ContentDeletionTargetKind.Comment)]
    [InlineData("admin", "missing", ContentDeletionTargetKind.Comment)]
    [InlineData("admin", "no-verifier", ContentDeletionTargetKind.Post)]
    [InlineData("admin", "thread-busy", ContentDeletionTargetKind.Comment)]
    public async Task AiAndAdminHideSucceedWhenMediaIsUnverifiableButRestoreIsBlocked(string actor, string condition,
        ContentDeletionTargetKind kind)
    {
        var thread = await SeedThreadAsync(kind);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var ct = deadline.Token;
        var verifier = condition == "no-verifier" ? null : new FakeObjectVerifier(condition == "missing" ? [] : thread.Keys);
        var command = Command(verifier);
        await using var writer = database.CreateContext();
        await using var busy = condition == "thread-busy" ? await writer.Database.BeginTransactionAsync(ct) : null;
        if (busy is not null)
        {
            // A concurrent writer owns a descendant row, both attachment rows and the direct object key.
            await writer.Database.ExecuteSqlAsync(
                $"SELECT 1 FROM \"Comments\" WHERE \"Id\" = {thread.DescendantId} FOR UPDATE", ct);
            await writer.Database.ExecuteSqlAsync(
                $"SELECT 1 FROM \"PostMedias\" WHERE \"Key\" = ANY({thread.Keys}) FOR UPDATE", ct);
            await writer.Database.ExecuteSqlAsync(
                $"SELECT 1 FROM \"CommentMedias\" WHERE \"Key\" = ANY({thread.Keys}) FOR UPDATE", ct);
            await writer.Database.ExecuteSqlAsync($"SELECT lock_media_object_key({thread.DirectKey})", ct);
        }

        var hidden = await HideAsync(command, actor, kind, thread.Id, ct);
        Assert.Equal(ModerationContentStatus.Applied, hidden.Status);
        // A hide never waits on or probes storage; only a restore re-verifies the objects it would expose.
        Assert.Empty(verifier?.Checks ?? []);
        await using (var verify = database.CreateContext())
        {
            var current = kind == ContentDeletionTargetKind.Post
                ? await verify.Posts.IgnoreQueryFilters().Where(p => p.Id == thread.Id && p.IsDeleted)
                    .Select(p => p.CurrentDeletionEventId).SingleAsync(ct)
                : await verify.Comments.IgnoreQueryFilters().Where(c => c.Id == thread.Id && c.IsDeleted)
                    .Select(c => c.CurrentDeletionEventId).SingleAsync(ct);
            Assert.Equal(hidden.EventId, current);
            Assert.True(await verify.ModerationTransitionIntents.AnyAsync(i => i.AuditEventId == hidden.EventId, ct));
            var manifest = await verify.ContentDeletionMediaManifests.SingleAsync(m => m.DeletionEventId == hidden.EventId, ct);
            var direct = System.Text.Json.JsonSerializer.Deserialize<ModerationAttachment[]>(manifest.Attachments)!;
            Assert.Equal(thread.DirectKey, Assert.Single(direct).Key);
        }

        var blocked = Guid.NewGuid();
        Assert.Equal(ModerationContentStatus.MediaUnavailable, (await command.RestoreAsync(kind, thread.Id,
            hidden.EventId!.Value, Admin, "reviewed", blocked, ct)).Status);
        if (busy is not null)
        {
            await busy.RollbackAsync(ct);
        }
        await using (var verify = database.CreateContext())
        {
            Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.OperationId == blocked, ct));
        }

        // The unverified hide stays restorable once every object it would expose verifies under the restore locks.
        Assert.Equal(ModerationContentStatus.Applied, (await Command(new FakeObjectVerifier(thread.Keys)).RestoreAsync(
            kind, thread.Id, hidden.EventId.Value, Admin, "reviewed", Guid.NewGuid(), ct)).Status);
    }

    [Theory]
    [InlineData(ContentDeletionTargetKind.Post)]
    [InlineData(ContentDeletionTargetKind.Comment)]
    public async Task CleanerRetainsManifestMediaAndSharedDescendantKeysAcrossModeration(ContentDeletionTargetKind kind)
    {
        var thread = await SeedThreadAsync(kind);
        var command = Command(new FakeObjectVerifier(thread.Keys));
        var hidden = await HideAsync(command, "ai", kind, thread.Id);
        Assert.Equal(ModerationContentStatus.Applied, hidden.Status);

        using var s3 = new FakeS3();
        var orphan = Guid.NewGuid().ToString();
        await SeedGrantsAsync(orphan);
        await CleanAsync(s3);
        Assert.Contains(orphan, s3.RequestedKeys);
        Assert.All(thread.Keys, key => Assert.DoesNotContain(key, s3.RequestedKeys));

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var gate = new PauseSqlGate();
        var restore = Command(new FakeObjectVerifier(thread.Keys), gate).RestoreAsync(kind, thread.Id, hidden.EventId!.Value,
            Admin, "reviewed", Guid.NewGuid(), deadline.Token);
        Task<string[]>? reserve = null;
        try
        {
            await gate.Reached.Task.WaitAsync(deadline.Token);
            await using var verifyLocks = database.CreateContext();
            foreach (var key in thread.Keys)
            {
                Assert.False(await verifyLocks.Database.SqlQuery<bool>($"""
                    SELECT lock_media_object_key({key}, false) AS "Value"
                    """).SingleAsync(deadline.Token));
            }
            // Exercise the reservation recheck with a stale candidate list while restore owns every key.
            var beforeLock = new BeforeKeyLock();
            var store = new MediaPurgeStore(new FixtureContextFactory(database, beforeLock));
            reserve = store.ReserveAsync("fake-media", thread.Keys, DateTime.UtcNow.AddHours(-1), deadline.Token);
            await beforeLock.Reached.Task.WaitAsync(deadline.Token);
        }
        finally
        {
            gate.Resume.TrySetResult();
            Assert.Equal(ModerationContentStatus.Applied, (await restore).Status);
            if (reserve is not null)
            {
                Assert.Empty(await reserve);
            }
        }

        await using var verify = database.CreateContext();
        Assert.Equal(2, await verify.ContentDeletionAuditEvents.CountAsync(e => e.TargetId == thread.Id));
        Assert.False(await verify.MediaPurgeReservations.AnyAsync(r => thread.Keys.Contains(r.Key)));
        Assert.True(await verify.CommentMedias.AnyAsync(m => m.Key == thread.DescendantKey));
        Assert.True(kind == ContentDeletionTargetKind.Post ? await verify.Posts.AnyAsync(p => p.Id == thread.Id)
            : await verify.Comments.AnyAsync(c => c.Id == thread.Id));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public async Task RestoreDeniesPendingOrConfirmedReservationsEvenWithVerifiedObjects(bool confirmed, bool descendant)
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post;
        var thread = await SeedThreadAsync(kind);
        var command = Command(new FakeObjectVerifier(thread.Keys));
        var hidden = await HideAsync(command, "ai", kind, thread.Id);
        Assert.Equal(ModerationContentStatus.Applied, hidden.Status);
        await using (var db = database.CreateContext())
        {
            // The compliant cleaner cannot create this combination. Exercise the guard against stale data.
            db.MediaPurgeReservations.Add(new() { Key = descendant ? thread.DescendantKey : thread.DirectKey,
                Bucket = "fake-media", ReservedAt = DateTime.UtcNow, ConfirmedAt = confirmed ? DateTime.UtcNow : null });
            await db.SaveChangesAsync();
        }

        var operation = Guid.NewGuid();
        Assert.Equal(ModerationContentStatus.MediaUnavailable, (await command.RestoreAsync(kind, thread.Id,
            hidden.EventId!.Value, Admin, "reviewed", operation)).Status);
        await using var verify = database.CreateContext();
        Assert.Equal(hidden.EventId, await verify.Posts.IgnoreQueryFilters().Where(p => p.Id == thread.Id)
            .Select(p => p.CurrentDeletionEventId).SingleAsync());
        Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.OperationId == operation));
    }

    [Fact]
    public async Task CleanupAfterOwnerOptOutWinsAgainstAnAlreadyVerifiedRestore()
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post;
        var thread = await SeedThreadAsync(kind);
        var verifier = new FakeObjectVerifier(thread.Keys);
        var command = Command(verifier);
        var hidden = await HideAsync(command, "ai", kind, thread.Id);
        Assert.Equal(ModerationContentStatus.Applied, hidden.Status);

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var verifying = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var finishVerification = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        verifier.OnCheck = async (_, ct) => { verifying.SetResult(); await finishVerification.Task.WaitAsync(ct); };
        var restore = command.RestoreAsync(kind, thread.Id, hidden.EventId!.Value, Admin, "reviewed", Guid.NewGuid(), deadline.Token);

        var deleting = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var acknowledge = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var s3 = new FakeS3 { OnDelete = async keys => { deleting.TrySetResult(); await acknowledge.Task; return Success(keys); } };
        Task? cleanup = null;
        try
        {
            await verifying.Task.WaitAsync(deadline.Token);
            var owner = new OwnerDeleteContentCommand(new FixtureContextFactory(database));
            Assert.Equal(OwnerDeleteContentResult.NoContent,
                await owner.ExecuteAsync(kind, thread.Id, thread.UserId, Guid.NewGuid(), deadline.Token));
            cleanup = CleanAsync(s3);
            await deleting.Task.WaitAsync(deadline.Token);
            Assert.Contains(thread.DirectKey, s3.RequestedKeys);
            Assert.DoesNotContain(thread.DescendantKey, s3.RequestedKeys);
            finishVerification.TrySetResult();
            Assert.Equal(ModerationContentStatus.NotRestorable, (await restore).Status);
        }
        finally
        {
            finishVerification.TrySetResult();
            acknowledge.TrySetResult();
            await restore;
            if (cleanup is not null)
            {
                await cleanup;
            }
        }

        await using var verify = database.CreateContext();
        Assert.NotNull(await verify.MediaPurgeReservations.Where(r => r.Key == thread.DirectKey)
            .Select(r => r.ConfirmedAt).SingleAsync());
        Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.RestoresDeletionEventId == hidden.EventId));
    }

    [Fact]
    public async Task IndependentlyOwnerDeletedDescendantStaysHiddenAndDoesNotBlockParentRestore()
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post;
        var thread = await SeedThreadAsync(kind);
        var hide = await HideAsync(Command(new FakeObjectVerifier(thread.Keys)), "ai", kind, thread.Id);
        Assert.Equal(ModerationContentStatus.Applied, hide.Status);
        var owner = new OwnerDeleteContentCommand(new FixtureContextFactory(database));
        Assert.Equal(OwnerDeleteContentResult.NoContent,
            await owner.ExecuteAsync(ContentDeletionTargetKind.Comment, thread.DescendantId, thread.UserId, Guid.NewGuid()));

        // The child's key is now shared only with an unrelated legacy-hidden row. Neither row extends retention.
        using var s3 = new FakeS3();
        await CleanAsync(s3);
        Assert.Contains(thread.DescendantKey, s3.RequestedKeys);
        Assert.DoesNotContain(thread.DirectKey, s3.RequestedKeys);
        var command = Command(new FakeObjectVerifier([thread.DirectKey]));
        Assert.Equal(ModerationContentStatus.Applied,
            (await command.RestoreAsync(kind, thread.Id, hide.EventId!.Value, Admin, "reviewed", Guid.NewGuid())).Status);

        await using var verify = database.CreateContext();
        Assert.True(await verify.Posts.AnyAsync(p => p.Id == thread.Id));
        var child = await verify.Comments.IgnoreQueryFilters().SingleAsync(c => c.Id == thread.DescendantId);
        Assert.True(child.IsDeleted);
        Assert.Equal(ContentDeletionActorType.User, child.DeletedBy);
        Assert.Equal(ModerationContentStatus.NotRestorable, (await command.RestoreAsync(ContentDeletionTargetKind.Comment,
            child.Id, child.CurrentDeletionEventId!.Value, Admin, "reviewed", Guid.NewGuid())).Status);
    }

    [Fact]
    public async Task ExpiredGrantsCannotPurgeLiveSharedOrEffectivelyHiddenDescendantKeys()
    {
        var liveKey = Guid.NewGuid().ToString();
        var descendantKey = Guid.NewGuid().ToString();
        var orphanKey = Guid.NewGuid().ToString();
        await using (var db = database.CreateContext())
        {
            var profile = NewAuthor();
            var live = NewPost(profile);
            var hidden = NewPost(profile);
            var descendant = new Comment { Author = profile, AuthorId = profile.Id, Post = hidden, Content = "descendant" };
            db.AddRange(new PostMedia { Post = live, Key = liveKey, Name = "live", Type = "image/png" },
                new CommentMedia { Comment = descendant, Key = descendantKey, Name = "descendant", Type = "image/png" },
                ExpiredGrant(liveKey), ExpiredGrant(descendantKey), ExpiredGrant(orphanKey));
            await db.SaveChangesAsync();
            // A pre-audit hide: inserting already-hidden content without a deletion event is rejected.
            Assert.Equal(1, await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, hidden.Id));
        }

        using var s3 = new FakeS3();
        await CleanAsync(s3);

        Assert.Contains(orphanKey, s3.RequestedKeys);
        Assert.DoesNotContain(liveKey, s3.RequestedKeys);
        Assert.DoesNotContain(descendantKey, s3.RequestedKeys);
        await using var verify = database.CreateContext();
        Assert.True(await verify.PostMedias.AnyAsync(m => m.Key == liveKey));
        Assert.True(await verify.CommentMedias.AnyAsync(m => m.Key == descendantKey));
    }

    [Fact]
    public async Task PartialDeleteAcknowledgmentsLeaveUnconfirmedKeysPendingForRetry()
    {
        var confirmed = Guid.NewGuid().ToString();
        var failed = Guid.NewGuid().ToString();
        var omitted = Guid.NewGuid().ToString();
        await SeedGrantsAsync(confirmed, failed, omitted);

        using var s3 = new FakeS3
        {
            OnDelete = keys => throw new DeleteObjectsException(new DeleteObjectsResponse
            {
                HttpStatusCode = HttpStatusCode.OK, DeletedObjects = [new DeletedObject { Key = confirmed }],
                DeleteErrors = [new DeleteError { Key = failed, Code = "InternalError" }]
            })
        };
        await CleanAsync(s3);

        await using (var verify = database.CreateContext())
        {
            Assert.False(await verify.MediaGrants.AnyAsync(g => g.Key == confirmed));
            Assert.True(await verify.MediaGrants.AnyAsync(g => g.Key == failed));
            Assert.True(await verify.MediaGrants.AnyAsync(g => g.Key == omitted));
            var reservations = await verify.MediaPurgeReservations
                .Where(r => r.Key == confirmed || r.Key == failed || r.Key == omitted).ToDictionaryAsync(r => r.Key);
            Assert.NotNull(reservations[confirmed].ConfirmedAt);
            Assert.Null(reservations[failed].ConfirmedAt);
            Assert.Null(reservations[omitted].ConfirmedAt);
        }

        s3.OnDelete = null;
        s3.RequestedKeys.Clear();
        await CleanAsync(s3);
        Assert.DoesNotContain(confirmed, s3.RequestedKeys);
        Assert.Contains(failed, s3.RequestedKeys);
        Assert.Contains(omitted, s3.RequestedKeys);
    }

    [Fact]
    public async Task CommittedReservationDeniesGrantActivationWhileStorageIsInFlight()
    {
        var key = Guid.NewGuid().ToString();
        await SeedGrantsAsync(key);
        var reached = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var s3 = new FakeS3 { OnDelete = async keys => { reached.SetResult(); await release.Task; return Success(keys); } };
        var cleanup = CleanAsync(s3);
        try
        {
            await reached.Task.WaitAsync(TimeSpan.FromSeconds(15));
            await using var verify = database.CreateContext();
            Assert.True(await verify.MediaPurgeReservations.AnyAsync(r => r.Key == key && r.ConfirmedAt == null));
            var rejected = await Assert.ThrowsAsync<PostgresException>(() => verify.MediaGrants.Where(g => g.Key == key)
                .ExecuteUpdateAsync(s => s.SetProperty(g => g.IsActive, true).SetProperty(g => g.OnHold, false)));
            Assert.Equal("media_key_not_reserved", rejected.ConstraintName);
        }
        finally
        {
            release.TrySetResult();
            await cleanup;
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task MissingOrUnverifiedObjectsDoNotRestoreMedia(bool hasVerifier)
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post;
        var thread = await SeedThreadAsync(kind);
        var hidden = await HideAsync(Command(new FakeObjectVerifier(thread.Keys)), "ai", kind, thread.Id);
        Assert.Equal(ModerationContentStatus.Applied, hidden.Status);

        // The direct object still exists; approval must cover descendant objects too.
        var operation = Guid.NewGuid();
        var command = Command(hasVerifier ? new FakeObjectVerifier([thread.DirectKey]) : null);
        Assert.Equal(ModerationContentStatus.MediaUnavailable, (await command.RestoreAsync(kind, thread.Id,
            hidden.EventId!.Value, Admin, "reviewed", operation)).Status);
        await using var verify = database.CreateContext();
        Assert.False(await verify.Posts.AnyAsync(p => p.Id == thread.Id));
        Assert.False(await verify.ContentDeletionAuditEvents.AnyAsync(e => e.OperationId == operation));
    }

    [Fact]
    public async Task AttachmentCommittedDuringPreflightRequiresNewVerification()
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post;
        var thread = await SeedThreadAsync(kind);
        var newKey = Guid.NewGuid().ToString();
        var hidden = await HideAsync(Command(new FakeObjectVerifier(thread.Keys)), "ai", kind, thread.Id);
        Assert.Equal(ModerationContentStatus.Applied, hidden.Status);

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var verifier = new FakeObjectVerifier(thread.Keys)
        {
            OnCheck = async (keys, ct) =>
            {
                Assert.DoesNotContain(newKey, keys);
                // A separate connection must be able to lock the target and attach to the descendant while
                // verification runs. If verification happens in the write transaction, this fails NOWAIT.
                await using var db = database.CreateContext();
                await using var tx = await db.Database.BeginTransactionAsync(ct);
                Assert.Equal(thread.Id, await db.Database.SqlQuery<string>($"""
                    SELECT "Id" AS "Value" FROM "Posts" WHERE "Id" = {thread.Id} FOR UPDATE NOWAIT
                    """).SingleAsync(ct));
                db.Add(new CommentMedia { CommentId = thread.DescendantId, Key = newKey, Name = "new", Type = "image/png" });
                await db.SaveChangesAsync(ct);
                await tx.CommitAsync(ct);
            }
        };
        var operation = Guid.NewGuid();
        Assert.Equal(ModerationContentStatus.MediaUnavailable, (await Command(verifier).RestoreAsync(kind, thread.Id,
            hidden.EventId!.Value, Admin, "reviewed", operation, deadline.Token)).Status);
        Assert.Equal(ModerationContentStatus.Applied, (await Command(new FakeObjectVerifier([.. thread.Keys, newKey]))
            .RestoreAsync(kind, thread.Id, hidden.EventId.Value, Admin, "reviewed", operation, deadline.Token)).Status);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task HideDoesNotWaitForAnAttachmentOrGrantWriterButRestoreFailsClosed(bool updateAttachment)
    {
        const ContentDeletionTargetKind kind = ContentDeletionTargetKind.Post;
        var thread = await SeedThreadAsync(kind);
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var command = Command(new FakeObjectVerifier(thread.Keys));
        ModerationContentResult hidden;
        await using (var db = database.CreateContext())
        await using (var tx = await db.Database.BeginTransactionAsync(deadline.Token))
        {
            Assert.Equal(1, updateAttachment
                ? await db.PostMedias.Where(m => m.Key == thread.DirectKey).ExecuteUpdateAsync(
                    setters => setters.SetProperty(m => m.Name, "updated"), deadline.Token)
                : await db.MediaGrants.Where(g => g.Key == thread.DirectKey).ExecuteUpdateAsync(
                    setters => setters.SetProperty(g => g.GrantedAt, DateTime.UtcNow), deadline.Token));
            hidden = await HideAsync(command, "ai", kind, thread.Id, deadline.Token);
            Assert.Equal(ModerationContentStatus.Applied, hidden.Status);
            Assert.Equal(ModerationContentStatus.MediaUnavailable, (await command.RestoreAsync(kind, thread.Id,
                hidden.EventId!.Value, Admin, "reviewed", Guid.NewGuid(), deadline.Token)).Status);
            await tx.CommitAsync(deadline.Token);
        }
        Assert.Equal(ModerationContentStatus.Applied, (await command.RestoreAsync(kind, thread.Id, hidden.EventId!.Value,
            Admin, "reviewed", Guid.NewGuid(), deadline.Token)).Status);
    }

    [Fact]
    public async Task AcknowledgedDeletionWithFailedFinalizationKeepsReservationForRetry()
    {
        var key = Guid.NewGuid().ToString();
        await SeedGrantsAsync(key);
        using var s3 = new FakeS3();
        var failure = new FailFinalization();
        Assert.Same(failure.Error, await Assert.ThrowsAsync<InvalidOperationException>(() => CleanAsync(s3, failure)));
        Assert.Contains(key, s3.RequestedKeys);
        await using (var verify = database.CreateContext())
        {
            Assert.Null(await verify.MediaPurgeReservations.Where(r => r.Key == key).Select(r => r.ConfirmedAt).SingleAsync());
            Assert.True(await verify.MediaGrants.AnyAsync(g => g.Key == key));
            var ex = await Assert.ThrowsAsync<PostgresException>(() => verify.MediaGrants.Where(g => g.Key == key)
                .ExecuteUpdateAsync(s => s.SetProperty(g => g.IsActive, true)));
            Assert.Equal("media_key_not_reserved", ex.ConstraintName);
        }

        s3.RequestedKeys.Clear();
        await CleanAsync(s3);
        Assert.Contains(key, s3.RequestedKeys);
        await using var final = database.CreateContext();
        Assert.NotNull(await final.MediaPurgeReservations.Where(r => r.Key == key).Select(r => r.ConfirmedAt).SingleAsync());
        Assert.False(await final.MediaGrants.AnyAsync(g => g.Key == key));
    }

    [Fact]
    public async Task ActivationOfAReservedKeyRejectsBeforeWaitingOnTheFinalizersKeyLock()
    {
        var key = Guid.NewGuid().ToString();
        await SeedGrantsAsync(key);
        var store = new MediaPurgeStore(new FixtureContextFactory(database));
        Assert.Equal([key], await store.ReserveAsync("fake-media", [key], DateTime.UtcNow.AddHours(-1), default));

        // Same lock order as confirmation: it holds the key before trying to update the grant row.
        await using var finalizer = database.CreateContext();
        await using var tx = await finalizer.Database.BeginTransactionAsync();
        await finalizer.Database.ExecuteSqlAsync($"SELECT lock_media_object_key({key})");
        await using var writer = database.CreateContext();
        await using var writeTx = await writer.Database.BeginTransactionAsync();
        await writer.Database.ExecuteSqlRawAsync("SET LOCAL lock_timeout = '2s'");
        var rejected = await Assert.ThrowsAsync<PostgresException>(() => writer.MediaGrants.Where(g => g.Key == key)
            .ExecuteUpdateAsync(s => s.SetProperty(g => g.IsActive, true)));
        Assert.Equal("media_key_not_reserved", rejected.ConstraintName);
    }

    private async Task<TestThread> SeedThreadAsync(ContentDeletionTargetKind kind)
    {
        var directKey = Guid.NewGuid().ToString();
        var descendantKey = Guid.NewGuid().ToString();
        var profile = NewAuthor();
        var post = NewPost(profile);
        var comment = new Comment { Post = post, Author = profile, AuthorId = profile.Id, Content = "top comment" };
        var child = new Comment { Post = post, ParentComment = comment, Author = profile, AuthorId = profile.Id, Content = "child" };
        var descendant = new Comment { Post = post, ParentComment = child, Author = profile, AuthorId = profile.Id, Content = "descendant" };
        await using var db = database.CreateContext();
        if (kind == ContentDeletionTargetKind.Post)
        {
            db.Add(new PostMedia { Post = post, Key = directKey, Name = "direct", Type = "image/png" });
        }
        else
        {
            db.Add(new CommentMedia { Comment = comment, Key = directKey, Name = "direct", Type = "image/png" });
        }
        var shared = NewPost(profile);
        db.AddRange(new CommentMedia { Comment = descendant, Key = descendantKey, Name = "descendant", Type = "image/png" },
            new PostMedia { Post = shared, Key = descendantKey, Name = "shared", Type = "image/png" },
            ExpiredGrant(directKey), ExpiredGrant(descendantKey));
        await db.SaveChangesAsync();
        // A pre-audit hidden post sharing the key: inserted visible, then hidden like a legacy release.
        Assert.Equal(1, await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, shared.Id));
        return new(kind == ContentDeletionTargetKind.Post ? post.Id : comment.Id, profile.User.Id, directKey, descendant.Id, descendantKey);
    }

    private sealed record TestThread(string Id, string UserId, string DirectKey, string DescendantId, string DescendantKey)
    {
        public string[] Keys => [DirectKey, DescendantKey];
    }

    private ModerationContentCommand Command(IModerationMediaObjectVerifier? verifier, IModerationMediaGate? gate = null) =>
        new(new FixtureContextFactory(database), gate ?? new SqlModerationMediaGate(), verifier);

    // Production entry points: the versioned AI decision and the Admin report-detail delete.
    private Task<ModerationContentResult> HideAsync(ModerationContentCommand command, string actor,
        ContentDeletionTargetKind kind, string id, CancellationToken ct = default) => actor == "ai"
        ? ModerationTestHides.AiAsync(command, kind, id, 1, Ai, ct)
        : ModerationTestHides.AdminAsync(database, command, kind, id, 1, Admin, ct: ct);

    private sealed class FakeObjectVerifier(IEnumerable<string> available) : IModerationMediaObjectVerifier
    {
        private readonly HashSet<string> _available = new(available, StringComparer.Ordinal);
        public Func<IReadOnlyList<string>, CancellationToken, Task>? OnCheck { get; set; }
        public List<IReadOnlyList<string>> Checks { get; } = [];

        public async Task<bool> AllExistAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken)
        {
            Checks.Add(keys);
            if (OnCheck is not null)
            {
                await OnCheck(keys, cancellationToken);
            }
            return keys.All(_available.Contains);
        }
    }

    private sealed class PauseSqlGate : IModerationMediaGate
    {
        private readonly SqlModerationMediaGate _gate = new();
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<bool> CanTransitionAsync(ExpertBridgeDbContext db, ModerationMediaTransition transition,
            CancellationToken cancellationToken)
        {
            var allowed = await _gate.CanTransitionAsync(db, transition, cancellationToken);
            Reached.SetResult();
            await Resume.Task.WaitAsync(cancellationToken);
            return allowed;
        }
    }

    private sealed class BeforeKeyLock : DbCommandInterceptor
    {
        public TaskCompletionSource Reached { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override ValueTask<InterceptionResult<int>> NonQueryExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.StartsWith("SELECT lock_media_object_key(", StringComparison.Ordinal))
            {
                Reached.TrySetResult();
            }
            return ValueTask.FromResult(result);
        }
    }

    private sealed class FailFinalization : DbTransactionInterceptor
    {
        public InvalidOperationException Error { get; } = new("Fixture: DB failed before finalization COMMIT.");

        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default)
        {
            if (eventData.Context!.ChangeTracker.Entries<ExpertBridge.Core.Entities.Media.MediaPurgeReservation>()
                .Any(r => r.Entity.ConfirmedAt != null))
            {
                throw Error;
            }
            return ValueTask.FromResult(result);
        }
    }

    private async Task SeedGrantsAsync(params string[] keys)
    {
        await using var db = database.CreateContext();
        db.AddRange(keys.Select(ExpiredGrant));
        await db.SaveChangesAsync();
    }

    private Task CleanAsync(FakeS3 s3, params IInterceptor[] interceptors) => ExecuteCleanerAsync(s3, "true", interceptors);

    private async Task ExecuteCleanerAsync(FakeS3 s3, string? enabled, params IInterceptor[] interceptors)
    {
        var type = Assembly.Load("ExpertBridge.Worker").GetType(
            "ExpertBridge.Worker.PeriodicJobs.S3Cleaning.S3CleaningPeriodicWorker", throwOnError: true)!;
        var logger = typeof(NullLogger<>).MakeGenericType(type).GetField("Instance")!.GetValue(null);
        var store = new MediaPurgeStore(new FixtureContextFactory(database, interceptors));
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["S3Cleaning:Enabled"] = enabled }).Build();
        using var services = new ServiceCollection().AddSingleton<IConfiguration>(configuration).BuildServiceProvider();
        var job = (IJob)ActivatorUtilities.CreateInstance(services, type, logger!, store, s3, new BucketOptions());
        await job.Execute(DispatchProxy.Create<IJobExecutionContext, JobContext>());
    }

    private sealed class FixtureContextFactory(PostgresFixture fixture, params IInterceptor[] interceptors)
        : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => new(new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(fixture.ConnectionString, o => o.UseVector()).AddInterceptors(interceptors).Options);
    }

    private static Profile NewAuthor()
    {
        var id = Guid.NewGuid().ToString("N");
        var user = new User
        {
            Email = $"{id}@example.test", Username = id, ProviderId = id, FirstName = "Test", LastName = "Author"
        };
        return new Profile
        {
            User = user, Email = user.Email, Username = id, FirstName = user.FirstName, LastName = user.LastName
        };
    }

    private static Post NewPost(Profile profile) =>
        new() { Author = profile, AuthorId = profile.Id, Title = "title", Content = "content" };

    private static MediaGrant ExpiredGrant(string key) =>
        new() { Key = key, OnHold = true, GrantedAt = DateTime.UtcNow.AddHours(-2) };

    public class JobContext : DispatchProxy
    {
        protected override object Invoke(MethodInfo? targetMethod, object?[]? args) =>
            targetMethod?.Name == "get_CancellationToken" ? CancellationToken.None : throw new NotSupportedException();
    }

    private sealed class BucketOptions : IOptionsSnapshot<AwsSettings>
    {
        public AwsSettings Value { get; } = new() { BucketName = "fake-media" };
        public AwsSettings Get(string? name) => Value;
    }

    private sealed class FakeS3() : AmazonS3Client(new AnonymousAWSCredentials(), new AmazonS3Config
    {
        ServiceURL = "http://127.0.0.1:1"
    })
    {
        public List<string> RequestedKeys { get; } = [];
        public Func<string[], Task<DeleteObjectsResponse>>? OnDelete { get; set; }

        public override Task<DeleteObjectsResponse> DeleteObjectsAsync(DeleteObjectsRequest request,
            CancellationToken cancellationToken = default)
        {
            var keys = request.Objects.Select(o => o.Key).ToArray();
            RequestedKeys.AddRange(keys);
            return OnDelete?.Invoke(keys) ?? Task.FromResult(Success(keys));
        }
    }

    private static DeleteObjectsResponse Success(IEnumerable<string> keys) => new()
    {
        HttpStatusCode = HttpStatusCode.OK, DeletedObjects = keys.Select(k => new DeletedObject { Key = k }).ToList()
    };
}

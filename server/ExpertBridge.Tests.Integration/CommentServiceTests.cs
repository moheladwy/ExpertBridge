// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Security.Claims;
using System.Text.Json;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Requests.CreateComment;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.CommentVotes;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Media.CommentMedia;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Logging.Abstractions;
using Pgvector;
using BadHttpRequestException = ExpertBridge.Core.Exceptions.BadHttpRequestException;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     Runs the comment read/write paths of issue #410 against a real PostgreSQL database, where the InMemory
///     provider used by the unit tests cannot show the generated SQL, the cartesian explosion, or pgvector columns.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class CommentServiceTests
{
    private const string EmbeddingColumn = "\"UserInterestEmbedding\"";
    private readonly PostgresFixture _db;

    /// <summary>Initializes a new instance of the <see cref="CommentServiceTests" /> class.</summary>
    public CommentServiceTests(PostgresFixture db)
    {
        _db = db;
    }

    /// <summary>
    ///     The post comments endpoint runs a constant number of commands regardless of thread size, and none of
    ///     them loads profile embeddings. Both fail on the pre-#410 eager-Include query.
    /// </summary>
    [Fact]
    public async Task GetCommentsByPostAsync_ShouldUseConstantCommandsAndNeverLoadEmbeddings()
    {
        // Arrange
        var small = await SeedThreadAsync(roots: 1, repliesPerRoot: 1);
        var large = await SeedThreadAsync(roots: 30, repliesPerRoot: 4);
        var recorder = new SqlCommandRecorder();

        // Act
        await using var db = _db.CreateContext(recorder);
        var service = CreateService(db);
        var smallResult = await service.GetCommentsByPostAsync(small.PostId, small.CallerId);
        var smallCommands = recorder.Commands.ToList();
        recorder.Clear();
        var largeResult = await service.GetCommentsByPostAsync(large.PostId, large.CallerId);
        var largeCommands = recorder.Commands.ToList();

        // Assert
        smallResult.Count.ShouldBe(1);
        largeResult.Count.ShouldBe(30);
        largeResult.ShouldAllBe(r => r.Replies.Count == 5);
        largeCommands.Count.ShouldBe(smallCommands.Count);
        largeCommands.Count.ShouldBeLessThanOrEqualTo(2); // post-exists check + one comment projection
        largeCommands.ShouldAllBe(sql => !sql.Contains(EmbeddingColumn, StringComparison.Ordinal));
    }

    /// <summary>
    ///     On PostgreSQL the endpoint returns two-level threads with correct ordering, per-comment vote counts,
    ///     caller vote state, author data and visible medias, and hides deleted comments and their descendants.
    /// </summary>
    [Fact]
    public async Task GetCommentsByPostAsync_ShouldReturnCorrectTwoLevelThreads()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 2, repliesPerRoot: 2);
        await using (var db = _db.CreateContext())
        {
            // Seed a legacy hidden reply to exercise ancestry without invoking the audited write command.
            (await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Comment, s.Id("r0-1"))).ShouldBe(1);
        }

        // Act
        await using var readDb = _db.CreateContext();
        var result = await CreateService(readDb).GetCommentsByPostAsync(s.PostId, s.CallerId);

        // Assert
        result.Select(r => r.Id).ShouldBe([s.Id("r0"), s.Id("r1")]);
        result[0].Replies.Select(r => r.Id).ShouldBe([s.Id("r0-0")]);
        result[1].Replies.Select(r => r.Id).ShouldBe([s.Id("r1-0"), s.Id("r1-1"), s.Id("r1-1-0")]);
        result[1].Replies[2].ParentCommentId.ShouldBe(s.Id("r1-1"));
        result.SelectMany(r => r.Replies).ShouldAllBe(r => r.Replies.Count == 0);

        var root = result[0];
        root.Upvotes.ShouldBe(2);
        root.Downvotes.ShouldBe(1);
        root.IsUpvoted.ShouldBeFalse();
        root.IsDownvoted.ShouldBeTrue();
        root.Author!.Id.ShouldBe(s.AuthorId);
        root.Author.Username.ShouldBe($"{s.Prefix}-author");
        root.Medias!.Select(m => m.Url).ShouldBe(
            [$"https://expert-bridge-media.s3.amazonaws.com/{s.Prefix}-key-0"]);

        var nested = result[1].Replies[2];
        nested.Upvotes.ShouldBe(2);
        nested.Downvotes.ShouldBe(1);
        nested.IsDownvoted.ShouldBeTrue();
    }

    /// <summary>
    ///     Anonymous callers (the API passes an empty profile ID) see counts but no personal vote state.
    /// </summary>
    [Fact]
    public async Task GetCommentsByPostAsync_ShouldNotMarkVotesForAnonymousCaller()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 1);

        // Act
        await using var db = _db.CreateContext();
        var result = await CreateService(db).GetCommentsByPostAsync(s.PostId, string.Empty);

        // Assert
        var all = result.Concat(result.SelectMany(r => r.Replies)).ToList();
        all.ShouldAllBe(c => c.Upvotes + c.Downvotes > 0);
        all.ShouldAllBe(c => !c.IsUpvoted && !c.IsDownvoted);
    }

    /// <summary>
    ///     A 60-deep reply chain still serializes with ASP.NET Core MVC's default JSON options (MaxDepth 32), so a
    ///     long thread cannot break the endpoint for every viewer.
    /// </summary>
    [Fact]
    public async Task GetCommentsByPostAsync_DeepThreadShouldSerializeWithMvcDefaults()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 0);
        await using (var db = _db.CreateContext())
        {
            var parentId = s.Id("r0");
            for (var i = 0; i < 60; i++)
            {
                var id = s.Id($"chain-{i}");
                db.Comments.Add(NewComment(id, s.AuthorId, s.PostId, null, parentId));
                parentId = id;
            }

            await db.SaveChangesAsync();
        }

        var mvcJson = new JsonOptions().JsonSerializerOptions;

        // Act
        await using var readDb = _db.CreateContext();
        var result = await CreateService(readDb).GetCommentsByPostAsync(s.PostId, s.CallerId);
        var json = JsonSerializer.Serialize(result, mvcJson);

        // Assert
        mvcJson.MaxDepth.ShouldBe(32);
        result.Single().Replies.Count.ShouldBe(60);
        json.ShouldContain(s.Id("chain-59"));
    }

    /// <summary>The job posting comments endpoint uses the same flat path.</summary>
    [Fact]
    public async Task GetCommentsByJobAsync_ShouldReturnTwoLevelThreadsWithoutEmbeddings()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 2, repliesPerRoot: 1, onJobPosting: true);
        var recorder = new SqlCommandRecorder();

        // Act
        await using var db = _db.CreateContext(recorder);
        var result = await CreateService(db).GetCommentsByJobAsync(s.JobPostingId!, s.CallerId);

        // Assert
        result.Select(r => r.Id).ShouldBe([s.Id("r0"), s.Id("r1")]);
        result[1].Replies.Select(r => r.Id).ShouldBe([s.Id("r1-0"), s.Id("r1-0-0")]);
        result.ShouldAllBe(r => r.JobPostingId == s.JobPostingId && r.PostId == null);
        recorder.Commands.ShouldAllBe(sql => !sql.Contains(EmbeddingColumn, StringComparison.Ordinal));
    }

    /// <summary>Single-comment reads (also used after edit and vote) work for replies, not just top-level comments.</summary>
    [Fact]
    public async Task GetCommentAsync_ShouldReturnReplies()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 1);

        // Act
        await using var db = _db.CreateContext();
        var reply = await CreateService(db).GetCommentAsync(s.Id("r0-0"), s.CallerId);

        // Assert
        reply.ShouldNotBeNull();
        reply!.ParentCommentId.ShouldBe(s.Id("r0"));
        reply.Upvotes.ShouldBe(2);
    }

    [Theory]
    [InlineData("deleted-parent")]
    [InlineData("deleted-parent-user")]
    [InlineData("banned-parent-profile")]
    [InlineData("banned-parent-user")]
    [InlineData("deleted-target-author")]
    [InlineData("cross-thread")]
    [InlineData("cycle")]
    public async Task PublicCommentReads_HideInvalidBranchesAndKeepVisibleSiblings(string invalidity)
    {
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 2);
        var parent = s.Id("r0-1");
        var child = s.Id("r0-1-0");
        var other = await SeedThreadAsync(roots: 1, repliesPerRoot: 0);
        await using (var write = _db.CreateContext())
        {
            var alternateProfile = s.Id("voter1");
            var alternateUser = s.Id("u-voter1");
            switch (invalidity)
            {
                case "deleted-parent":
                    await LegacyVisibility.HideAsync(write, ContentDeletionTargetKind.Comment, parent);
                    break;
                case "deleted-parent-user":
                case "banned-parent-profile":
                case "banned-parent-user":
                    await write.Comments.Where(c => c.Id == parent).ExecuteUpdateAsync(set => set.SetProperty(c => c.AuthorId, alternateProfile));
                    if (invalidity == "deleted-parent-user")
                        await write.Users.Where(u => u.Id == alternateUser).ExecuteUpdateAsync(set => set.SetProperty(u => u.IsDeleted, true));
                    else if (invalidity == "banned-parent-user")
                        await write.Users.Where(u => u.Id == alternateUser).ExecuteUpdateAsync(set => set.SetProperty(u => u.IsBanned, true));
                    else
                        await write.Profiles.Where(p => p.Id == alternateProfile).ExecuteUpdateAsync(set => set.SetProperty(p => p.IsBanned, true));
                    break;
                case "deleted-target-author":
                    await write.Comments.Where(c => c.Id == child).ExecuteUpdateAsync(set => set.SetProperty(c => c.AuthorId, alternateProfile));
                    await write.Profiles.Where(p => p.Id == alternateProfile).ExecuteUpdateAsync(set => set.SetProperty(p => p.IsDeleted, true));
                    break;
                case "cross-thread":
                    await write.Comments.Where(c => c.Id == parent).ExecuteUpdateAsync(set => set.SetProperty(c => c.ParentCommentId, other.Id("r0")));
                    break;
                case "cycle":
                    await write.Comments.Where(c => c.Id == parent).ExecuteUpdateAsync(set => set.SetProperty(c => c.ParentCommentId, child));
                    break;
                default:
                    throw new ArgumentOutOfRangeException(nameof(invalidity), invalidity, "Unsupported visibility scenario.");
            }
        }

        await using var read = _db.CreateContext();
        var service = CreateService(read);
        var visible = await service.GetCommentsByPostAsync(s.PostId, s.CallerId);
        var sibling = visible.Single().Replies.Single(c => c.Id == s.Id("r0-0"));
        sibling.IsDownvoted.ShouldBeTrue();
        sibling.Medias.Count.ShouldBe(1);
        (await service.GetCommentAsync(child, s.CallerId)).ShouldBeNull();
        if (invalidity != "deleted-target-author")
        {
            visible.Single().Replies.Select(c => c.Id).ShouldBe([s.Id("r0-0")]);
            (await service.GetCommentAsync(parent, s.CallerId)).ShouldBeNull();
            var direct = await service.GetCommentAsync(s.Id("r0"), s.CallerId);
            direct!.Replies.Select(c => c.Id).ShouldBe([s.Id("r0-0")]);
            var legacy = await service.GetCommentsByProfileAsync(s.AuthorId, s.CallerId);
            legacy.Single().Replies.Select(c => c.Id).ShouldBe([s.Id("r0-0")]);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PublicCommentReads_HideThreadsOwnedByInactiveAuthors(bool onJobPosting)
    {
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 0, onJobPosting);
        await using (var write = _db.CreateContext())
        {
            await write.Comments.Where(c => c.Id == s.Id("r0"))
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.AuthorId, s.CallerId));
            await write.Users.Where(u => u.Id == s.Id("u-author"))
                .ExecuteUpdateAsync(set => set.SetProperty(u => u.IsDeleted, true));
        }

        await using var read = _db.CreateContext();
        var service = CreateService(read);
        (await service.GetCommentAsync(s.Id("r0"), s.CallerId)).ShouldBeNull();
        (await service.GetCommentsByProfileAsync(s.CallerId, s.CallerId)).ShouldBeEmpty();
        var getThread = () => onJobPosting
            ? service.GetCommentsByJobAsync(s.JobPostingId!, s.CallerId)
            : service.GetCommentsByPostAsync(s.PostId, s.CallerId);
        await getThread.ShouldThrowAsync<PostNotFoundException>();
    }

    /// <summary>A reply must target the same post as its parent; otherwise it is rejected and nothing is saved.</summary>
    [Fact]
    public async Task CreateCommentAsync_ShouldRejectReplyOnDifferentPostThanParent()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 0);
        var other = await SeedThreadAsync(roots: 0, repliesPerRoot: 0);
        await using var db = _db.CreateContext();
        var author = await db.Profiles.SingleAsync(p => p.Id == s.AuthorId);
        var request = new CreateCommentRequest
        {
            Content = "cross-post reply",
            PostId = other.PostId,
            ParentCommentId = s.Id("r0")
        };

        // Act
        var act = () => CreateService(db).CreateCommentAsync(request, author);

        // Assert
        await act.ShouldThrowAsync<BadHttpRequestException>();
        (await db.Comments.CountAsync(c => c.PostId == other.PostId)).ShouldBe(0);
    }

    /// <summary>
    ///     The current-user profile lookup selects only the profile ID (no embedding) and returns null for unknown
    ///     users and deleted profiles.
    /// </summary>
    [Fact]
    public async Task GetCurrentUserProfileIdAsync_ShouldSelectOnlyTheProfileId()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 0, repliesPerRoot: 0);
        var recorder = new SqlCommandRecorder();
        await using var db = _db.CreateContext(recorder);

        // Act
        var found = await Helper(db, $"{s.Prefix}-caller@test.io").GetCurrentUserProfileIdAsync();
        var unknown = await Helper(db, $"{s.Prefix}-nobody@test.io").GetCurrentUserProfileIdAsync();
        var commands = recorder.Commands.ToList();

        var caller = await db.Profiles.SingleAsync(p => p.Id == s.CallerId);
        db.Profiles.Remove(caller); // soft delete
        await db.SaveChangesAsync();
        var deleted = await Helper(db, $"{s.Prefix}-caller@test.io").GetCurrentUserProfileIdAsync();

        // Assert
        found.ShouldBe(s.CallerId);
        unknown.ShouldBeNull();
        deleted.ShouldBeNull();
        commands.ShouldAllBe(sql => !sql.Contains(EmbeddingColumn, StringComparison.Ordinal));
    }

    /// <summary>
    ///     The data migration moves replies whose post/job posting differs from their thread's top-level comment
    ///     onto that thread, at every depth, and leaves consistent and cyclic rows alone.
    /// </summary>
    [Fact]
    public async Task AlignReplyOwnershipMigration_ShouldMoveMismatchedRepliesOntoTheirThread()
    {
        // Arrange
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 1);
        var other = await SeedThreadAsync(roots: 0, repliesPerRoot: 0);
        await using var db = _db.CreateContext();
        await db.Database.ExecuteSqlRawAsync(
            """UPDATE "Comments" SET "PostId" = {0} WHERE "Id" IN ({1}, {2})""",
            other.PostId, s.Id("r0-0"), s.Id("r0-0-0"));

        var migrator = db.GetService<IMigrator>();
        var migrations = db.Database.GetMigrations().ToList();
        var target = migrations.IndexOf("20261203160000_AlignReplyOwnershipWithThreadRoot");
        target.ShouldBeGreaterThan(0);

        // Act
        await migrator.MigrateAsync(migrations[target - 1]);
        await migrator.MigrateAsync(migrations[^1]);

        // Assert
        var postIds = await db.Comments.AsNoTracking()
            .Where(c => c.Id.StartsWith(s.Prefix))
            .Select(c => c.PostId)
            .Distinct()
            .ToListAsync();
        postIds.ShouldBe([s.PostId]);
    }

    [Theory]
    [InlineData("create", false, "thread")]
    [InlineData("create", true, "thread")]
    [InlineData("create", false, "ancestor")]
    [InlineData("create", true, "parent")]
    [InlineData("edit", false, "ancestor")]
    [InlineData("edit", true, "thread")]
    [InlineData("vote", false, "author")]
    [InlineData("vote", true, "ancestor")]
    public async Task VisibilityMutationRejectsUnavailableCommentGraph(string action, bool onJob, string hidden)
    {
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 1, onJobPosting: onJob);
        var reply = s.Id("r0-0-0");
        if (hidden == "ancestor")
            await HideRootAsync(s.Id("r0"));
        await using (var seed = _db.CreateContext())
        {
            if (hidden == "thread" || hidden == "parent")
            {
                var entityId = hidden == "thread" ? (onJob ? s.JobPostingId : s.PostId) : s.Id("r0-0-0");
                if (hidden == "parent")
                    (await seed.Comments.Where(c => c.Id == entityId).ExecuteUpdateAsync(u => u.SetProperty(c => c.AuthorId, s.CallerId))).ShouldBe(1);
                else
                {
                    var changed = onJob ? await seed.JobPostings.Where(j => j.Id == entityId).ExecuteUpdateAsync(u => u.SetProperty(j => j.AuthorId, s.CallerId))
                        : await seed.Posts.Where(p => p.Id == entityId).ExecuteUpdateAsync(u => u.SetProperty(p => p.AuthorId, s.CallerId));
                    changed.ShouldBe(1);
                }
                (await seed.Profiles.Where(p => p.Id == s.CallerId).ExecuteUpdateAsync(u => u.SetProperty(p => p.IsBanned, true))).ShouldBe(1);
            }
            if (hidden == "author")
                (await seed.Users.Where(u => u.Id == $"{s.Prefix}-u-author").ExecuteUpdateAsync(u => u.SetProperty(p => p.IsBanned, true))).ShouldBe(1);
        }
        await using var db = _db.CreateContext();
        var service = CreateService(db);
        var actor = await db.Profiles.SingleAsync(p => p.Id == (action == "vote" ? s.CallerId : s.AuthorId));
        if (action == "create")
        {
            Func<Task> create = () => service.CreateCommentAsync(new CreateCommentRequest
            {
                Content = "New reply", PostId = onJob ? null : s.PostId, JobPostingId = s.JobPostingId,
                ParentCommentId = hidden == "thread" ? null : reply
            }, actor);
            if (hidden == "thread") await create.ShouldThrowAsync<PostNotFoundException>();
            else await create.ShouldThrowAsync<CommentNotFoundException>();
        }
        else if (action == "edit")
            await Should.ThrowAsync<CommentNotFoundException>(() => service.EditCommentAsync(reply, new() { Content = "Edited" }, actor));
        else
            await Should.ThrowAsync<CommentNotFoundException>(() => service.VoteCommentAsync(reply, actor, false));

        await using var verify = _db.CreateContext();
        (await verify.Comments.CountAsync(c => onJob ? c.JobPostingId == s.JobPostingId : c.PostId == s.PostId))
            .ShouldBe(hidden == "ancestor" ? 2 : 3);
        (await verify.Comments.Where(c => c.Id == reply).Select(c => c.Content).SingleAsync()).ShouldBe(reply);
        (await verify.CommentVotes.AnyAsync(v => v.CommentId == reply && v.ProfileId == s.CallerId && !v.IsUpvote)).ShouldBeTrue();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task VisibilityMutationResponseKeepsOnlyPublicReplies(bool edit)
    {
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 2);
        await using var db = _db.CreateContext();
        var root = s.Id("r0");
        (await db.Comments.Where(c => c.Id == s.Id("r0-1"))
            .ExecuteUpdateAsync(u => u.SetProperty(c => c.AuthorId, $"{s.Prefix}-voter1"))).ShouldBe(1);
        (await db.Profiles.Where(p => p.Id == $"{s.Prefix}-voter1")
            .ExecuteUpdateAsync(u => u.SetProperty(p => p.IsBanned, true))).ShouldBe(1);
        var actor = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == (edit ? s.AuthorId : s.CallerId));
        var service = CreateService(db);
        var result = edit ? await service.EditCommentAsync(root, new() { Content = root }, actor)
            : await service.VoteCommentAsync(root, actor, false);
        result.ShouldNotBeNull().Replies.Select(c => c.Id).ShouldBe([s.Id("r0-0")]);
        result.IsDownvoted.ShouldBeFalse();
        result.Downvotes.ShouldBe(edit ? 1 : 0);
    }

    [Fact]
    public async Task EditingContent_SetsEditedAt_AndANoOpEditLeavesIt()
    {
        // #481: a new comment has no edit time; a real edit sets it; re-sending the same content doesn't move it.
        var s = await SeedThreadAsync(roots: 1, repliesPerRoot: 0);
        var root = s.Id("r0");
        await using var db = _db.CreateContext();
        var author = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == s.AuthorId);
        (await db.Comments.AsNoTracking().SingleAsync(c => c.Id == root)).UpdatedAt.ShouldBeNull();

        var before = DateTime.UtcNow.AddSeconds(-1);
        var edited = (await CreateService(db).EditCommentAsync(root, new() { Content = "Edited answer" }, author))
            .ShouldNotBeNull();
        var editedAt = edited.EditedAt.ShouldNotBeNull();
        editedAt.ShouldBeGreaterThan(before);
        edited.LastModified.ShouldBe(editedAt);

        await using var again = _db.CreateContext();
        var unchanged = await CreateService(again).EditCommentAsync(root, new() { Content = "Edited answer" }, author);
        unchanged.ShouldNotBeNull().EditedAt.ShouldBe(editedAt);
        await using var read = _db.CreateContext();
        (await read.Comments.AsNoTracking().SingleAsync(c => c.Id == root)).UpdatedAt.ShouldBe(editedAt);
    }

    [Fact]
    public async Task VisibilityMutationDoesNotSaveVoteWhenAncestorHideCommitsAfterLookup()
    {
        var seed = await SeedThreadAsync(roots: 1, repliesPerRoot: 1);
        var target = seed.Id("r0-0-0");
        var barrier = new CommentLookupBarrier();
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(_db.ConnectionString, o => o.UseVector().EnableRetryOnFailure())
            .AddInterceptors(barrier).Options;
        await using var db = new ExpertBridgeDbContext(options);
        var actor = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == seed.CallerId);
        var vote = CreateService(db).VoteCommentAsync(target, actor, false);
        try
        {
            await barrier.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
            await HideRootAsync(seed.Id("r0"));
        }
        finally { barrier.Release.TrySetResult(); }

        await Should.ThrowAsync<CommentNotFoundException>(() => vote);
        await using var verify = _db.CreateContext();
        (await verify.CommentVotes.AnyAsync(v => v.CommentId == target && v.ProfileId == actor.Id && !v.IsUpvote))
            .ShouldBeTrue();
    }

    [Theory]
    [InlineData("create")]
    [InlineData("edit")]
    [InlineData("vote")]
    public async Task VisibilityMutationResponseDoesNotReturnBodyWhenAncestorHidesAfterCommit(string action)
    {
        var seed = await SeedThreadAsync(roots: 1, repliesPerRoot: 1);
        var target = seed.Id("r0-0-0");
        var commit = new HideAfterMutationCommit(() => HideRootAsync(seed.Id("r0")));
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(_db.ConnectionString, o => o.UseVector().EnableRetryOnFailure())
            .AddInterceptors(commit).Options;
        await using var db = new ExpertBridgeDbContext(options);
        var actor = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == (action == "edit" ? seed.AuthorId : seed.CallerId));
        var publisher = BrokerProxy.Create<MassTransit.IPublishEndpoint>();
        var service = CreateService(db, publisher);
        if (action == "create")
        {
            await Should.ThrowAsync<CommentNotFoundException>(() => service.CreateCommentAsync(new CreateCommentRequest
            {
                Content = "Public at commit", PostId = seed.PostId, ParentCommentId = target
            }, actor));
            ((BrokerProxy)(object)publisher).Published.OfType<ExpertBridge.Contract.Messages.SendNotificationsRequestMessage>().ShouldBeEmpty();
        }
        else if (action == "edit")
            (await service.EditCommentAsync(target, new() { Content = "Public at commit" }, actor)).ShouldBeNull();
        else
            await Should.ThrowAsync<CommentNotFoundException>(() => service.VoteCommentAsync(target, actor, false));

        commit.Applied.ShouldBeTrue();
        await using var verify = _db.CreateContext();
        (await verify.PublicComments().AnyAsync(c => c.Id == target)).ShouldBeFalse();
        if (action == "create")
            (await verify.Comments.AnyAsync(c => c.ParentCommentId == target && c.AuthorId == actor.Id && c.Content == "Public at commit")).ShouldBeTrue();
        else if (action == "edit")
            (await verify.Comments.Where(c => c.Id == target).Select(c => c.Content).SingleAsync()).ShouldBe("Public at commit");
        else
            (await verify.CommentVotes.AnyAsync(v => v.CommentId == target && v.ProfileId == actor.Id)).ShouldBeFalse();
    }

    private sealed class HideAfterMutationCommit(Func<Task> hide) : Microsoft.EntityFrameworkCore.Diagnostics.DbTransactionInterceptor
    {
        internal bool Applied { get; private set; }
        public override async Task TransactionCommittedAsync(System.Data.Common.DbTransaction transaction,
            Microsoft.EntityFrameworkCore.Diagnostics.TransactionEndEventData eventData, CancellationToken cancellationToken = default)
        {
            if (Applied) return;
            Applied = true;
            await hide();
        }
    }

    private sealed class CommentLookupBarrier : Microsoft.EntityFrameworkCore.Diagnostics.DbCommandInterceptor
    {
        internal TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public override async ValueTask<System.Data.Common.DbDataReader> ReaderExecutedAsync(
            System.Data.Common.DbCommand command, Microsoft.EntityFrameworkCore.Diagnostics.CommandExecutedEventData eventData,
            System.Data.Common.DbDataReader result, CancellationToken cancellationToken = default)
        {
            if (command.CommandText.Contains("FROM \"Comments\"", StringComparison.Ordinal) && Entered.TrySetResult())
                await Release.Task.WaitAsync(cancellationToken);
            return result;
        }
    }

    private async Task HideRootAsync(string id)
    {
        await using var db = _db.CreateContext();
        (await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Comment, id)).ShouldBe(1);
    }

    private static CommentService CreateService(ExpertBridgeDbContext db, MassTransit.IPublishEndpoint? publisher = null)
    {
        publisher ??= BrokerProxy.Create<MassTransit.IPublishEndpoint>();
        return new CommentService(
            db,
            null!,
            new ExpertBridge.Notifications.NotificationFacade(publisher),
            new ExpertBridge.Application.Services.TaggingService(db, publisher),
            NullLogger<CommentService>.Instance,
            publisher,
            new CreateCommentRequestValidator(),
            new ExpertBridge.Contract.Requests.EditComment.EditCommentRequestValidator());
    }

    private static AuthorizationHelper Helper(ExpertBridgeDbContext db, string email)
    {
        var context = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Email, email)], "test"))
        };
        return new AuthorizationHelper(db, new HttpContextAccessor { HttpContext = context });
    }

    /// <summary>
    ///     Seeds an author, a caller and two voters (all with embeddings), a post or job posting, and
    ///     <paramref name="roots" /> top-level comments with <paramref name="repliesPerRoot" /> replies each; the
    ///     last reply of every root gets one nested reply. Every comment has 2 upvotes and 1 downvote (the
    ///     caller's) and two medias, one of them soft-deleted. Timestamps follow seed order.
    /// </summary>
    private async Task<Seed> SeedThreadAsync(int roots, int repliesPerRoot, bool onJobPosting = false)
    {
        var s = new Seed(Guid.NewGuid().ToString("N")[..12], onJobPosting);
        var t0 = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        await using var db = _db.CreateContext();

        foreach (var name in new[] { "author", "caller", "voter1", "voter2" })
        {
            var user = new User
            {
                Id = $"{s.Prefix}-u-{name}",
                ProviderId = $"{s.Prefix}-p-{name}",
                Email = $"{s.Prefix}-{name}@test.io",
                Username = $"{s.Prefix}-{name}",
                FirstName = "First",
                LastName = "Last"
            };
            db.Add(user);
            db.Add(new Profile
            {
                Id = $"{s.Prefix}-{name}",
                UserId = user.Id,
                Email = user.Email,
                Username = user.Username,
                FirstName = "First",
                LastName = "Last",
                UserInterestEmbedding = new Vector(Enumerable.Range(0, 1024).Select(i => i / 1024f).ToArray())
            });
        }

        if (onJobPosting)
        {
            db.Add(new JobPosting
            {
                Id = s.JobPostingId!,
                Title = "Job",
                Content = "Job",
                AuthorId = s.AuthorId,
                Budget = 10,
                Area = "Cairo"
            });
        }
        else
        {
            db.Add(new Post { Id = s.PostId, Title = "Post", Content = "Post", AuthorId = s.AuthorId });
        }

        var comments = new List<Comment>();
        for (var r = 0; r < roots; r++)
        {
            comments.Add(NewComment(s.Id($"r{r}"), s.AuthorId, s.PostId, s.JobPostingId, null));
            for (var k = 0; k < repliesPerRoot; k++)
            {
                comments.Add(NewComment(s.Id($"r{r}-{k}"), s.AuthorId, s.PostId, s.JobPostingId, s.Id($"r{r}")));
            }

            if (repliesPerRoot > 0)
            {
                var last = s.Id($"r{r}-{repliesPerRoot - 1}");
                comments.Add(NewComment($"{last}-0", s.AuthorId, s.PostId, s.JobPostingId, last));
            }
        }

        db.Comments.AddRange(comments);
        await db.SaveChangesAsync();

        for (var i = 0; i < comments.Count; i++)
        {
            var c = comments[i];
            c.CreatedAt = t0.AddMinutes(i);
            db.AddRange(
                new CommentVote { CommentId = c.Id, ProfileId = $"{s.Prefix}-voter1", IsUpvote = true },
                new CommentVote { CommentId = c.Id, ProfileId = $"{s.Prefix}-voter2", IsUpvote = true },
                new CommentVote { CommentId = c.Id, ProfileId = s.CallerId, IsUpvote = false },
                new CommentMedia { CommentId = c.Id, Name = "m", Type = "image/png", Key = $"{s.Prefix}-key-{i}" },
                new CommentMedia
                {
                    CommentId = c.Id,
                    Name = "m",
                    Type = "image/png",
                    Key = $"{s.Prefix}-gone-{i}",
                    IsDeleted = true
                });
        }

        await db.SaveChangesAsync();
        return s;
    }

    private static Comment NewComment(string id, string authorId, string? postId, string? jobId, string? parentId)
    {
        return new Comment
        {
            Id = id,
            AuthorId = authorId,
            PostId = jobId == null ? postId : null,
            JobPostingId = jobId,
            ParentCommentId = parentId,
            Content = id
        };
    }

    private sealed record Seed(string Prefix, bool OnJobPosting)
    {
        public string AuthorId => $"{Prefix}-author";

        public string CallerId => $"{Prefix}-caller";

        public string PostId => $"{Prefix}-post";

        public string? JobPostingId => OnJobPosting ? $"{Prefix}-job" : null;

        public string Id(string name)
        {
            return $"{Prefix}-{name}";
        }
    }
}

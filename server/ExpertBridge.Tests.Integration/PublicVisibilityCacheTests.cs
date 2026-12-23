using System.Text.Json;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Requests.SearchPost;
using ExpertBridge.Core.Entities.PostVotes;
using ExpertBridge.Core.Exceptions;
using Microsoft.Extensions.Logging.Abstractions;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Media.CommentMedia;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Pgvector;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class PublicVisibilityCacheTests(PostgresFixture database)
{
    [Theory]
    [InlineData("similar-result")]
    [InlineData("similar-source")]
    [InlineData("suggested-result")]
    public async Task WarmPostRecommendations_ReflectCommittedHideRestoreAndCurrentText(string scenario)
    {
        var fixture = await SeedAsync();
        var similarSource = scenario == "similar-source";
        var suggested = scenario == "suggested-result";
        var path = suggested ? "/api/posts/suggested?limit=1" : $"/api/posts/{fixture.SourceId}/similar?limit=1";
        var email = suggested ? fixture.Email : null;
        var hiddenId = similarSource ? fixture.SourceId : fixture.CandidateId;
        await using var api = new ProfilePaginationApi(database);

        var fresh = await api.GetAsync(path, email);
        fresh.Status.ShouldBe(200);
        AssertCandidate(fresh.Body, fixture.CandidateId, fixture.Title, fixture.Body);
        var warm = await api.GetAsync(path, email);
        warm.Body.GetRawText().ShouldBe(fresh.Body.GetRawText());

        var deletion = await DeleteAsync(ContentDeletionTargetKind.Post, hiddenId);
        foreach (var bypassHttpCache in new[] { true, false })
        {
            var hidden = await api.GetAsync(path, email, bypassHttpCache);
            hidden.Status.ShouldBe(200);
            hidden.Body.GetRawText().ShouldNotContain(fixture.CandidateId);
            hidden.Body.GetRawText().ShouldNotContain(fixture.Title);
            hidden.Body.GetRawText().ShouldNotContain(fixture.Body);
            if (similarSource)
                hidden.Body.GetArrayLength().ShouldBe(0);
            hidden.CacheControl.ShouldContain("no-store");
        }

        await RestoreAsync(ContentDeletionTargetKind.Post, hiddenId, deletion);
        var restored = await api.GetAsync(path, email);
        AssertCandidate(restored.Body, fixture.CandidateId, fixture.Title, fixture.Body);

        await using (var write = database.CreateContext())
        {
            var post = await write.Posts.SingleAsync(p => p.Id == fixture.CandidateId);
            post.Title += " revised";
            post.Content += " revised";
            await write.SaveChangesAsync(); // The input edit invalidates the old embedding.
            (await write.Posts.Where(p => p.Id == fixture.CandidateId)
                .ExecuteUpdateAsync(set => set.SetProperty(p => p.Embedding, fixture.Embedding))).ShouldBe(1);
        }

        var current = await api.GetAsync(path, email);
        AssertCandidate(current.Body, fixture.CandidateId, fixture.Title + " revised", fixture.Body + " revised");
    }

    [Fact]
    public async Task WarmCommentReads_RestoreOnlyBranchesWithoutTheirOwnDeletion()
    {
        var fixture = await SeedAsync();
        var root = fixture.SourceId + "-root";
        var child = fixture.SourceId + "-child";
        var hiddenChild = fixture.SourceId + "-private-child";
        var media = fixture.SourceId + "-reply-media";
        await using (var seed = database.CreateContext())
        {
            seed.AddRange(
                new Comment { Id = root, AuthorId = fixture.SourceAuthor, PostId = fixture.SourceId, Content = "Root" },
                new Comment { Id = child, AuthorId = fixture.SourceAuthor, PostId = fixture.SourceId, ParentCommentId = root, Content = "Reply" },
                new Comment { Id = hiddenChild, AuthorId = fixture.SourceAuthor, PostId = fixture.SourceId, ParentCommentId = root, Content = "Private reply" },
                new CommentMedia { CommentId = child, Name = "reply", Key = media, Type = "image/png" });
            await seed.SaveChangesAsync();
            // A pre-audit hide: inserting already-hidden content without a deletion event is rejected.
            (await LegacyVisibility.HideAsync(seed, ContentDeletionTargetKind.Comment, hiddenChild)).ShouldBe(1);
        }

        await using var api = new ProfilePaginationApi(database);
        var direct = $"/api/comments/{child}";
        var thread = $"/api/posts/{fixture.SourceId}/comments";
        var legacy = $"/api/profiles/{fixture.SourceAuthor}/comments";
        var paged = legacy + "/paged";
        var postPath = $"/api/posts/{fixture.SourceId}";
        var history = $"/api/profiles/{fixture.SourceAuthor}/posts";
        (await api.GetAsync(direct, fixture.Email)).Body.GetRawText().ShouldContain(media);
        (await api.GetAsync(thread)).Body.GetRawText().ShouldContain(media);
        (await api.GetAsync(legacy)).Body.GetRawText().ShouldContain(media);
        (await api.GetAsync(paged)).Body.GetProperty("pagination").GetProperty("totalItems").GetInt32().ShouldBe(1);
        (await api.GetAsync(postPath)).Body.GetProperty("comments").GetInt32().ShouldBe(2);
        (await api.GetAsync(history)).Body[0].GetProperty("comments").GetInt32().ShouldBe(2);

        var deletion = await DeleteAsync(ContentDeletionTargetKind.Comment, root);
        (await api.GetAsync(direct, fixture.Email)).Status.ShouldBe(404);
        (await api.GetAsync(thread)).Body.GetArrayLength().ShouldBe(0);
        (await api.GetAsync(legacy)).Body.GetArrayLength().ShouldBe(0);
        (await api.GetAsync(paged)).Body.GetProperty("pagination").GetProperty("totalItems").GetInt32().ShouldBe(0);
        (await api.GetAsync(postPath)).Body.GetProperty("comments").GetInt32().ShouldBe(0);
        (await api.GetAsync(history)).Body[0].GetProperty("comments").GetInt32().ShouldBe(0);

        await RestoreAsync(ContentDeletionTargetKind.Comment, root, deletion);
        (await api.GetAsync(direct, fixture.Email)).Body.GetRawText().ShouldContain(media);
        var restored = (await api.GetAsync(thread)).Body;
        restored[0].GetProperty("replies")[0].GetProperty("parentCommentId").GetString().ShouldBe(root);
        restored.GetRawText().ShouldNotContain(hiddenChild);
        (await api.GetAsync($"/api/comments/{hiddenChild}", fixture.Email)).Status.ShouldBe(404);
        (await api.GetAsync(paged)).Body.GetProperty("pagination").GetProperty("totalItems").GetInt32().ShouldBe(1);
        (await api.GetAsync(postPath)).Body.GetProperty("comments").GetInt32().ShouldBe(2);
    }

    [Theory]
    [InlineData("search")]
    [InlineData("cursor")]
    [InlineData("offset")]
    public async Task VisibilityRankingFiltersBeforePagingAndCountsOnlyPublicComments(string path)
    {
        var seed = await SeedAsync();
        var candidateAuthor = seed.Prefix + "-author";
        await using var db = database.CreateContext();
        var slightlyFarther = seed.Embedding.ToArray();
        slightlyFarther[0] = 0.1f;
        (await db.Posts.Where(p => p.Id == seed.SourceId)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.Embedding, new Vector(slightlyFarther)))).ShouldBe(1);
        (await db.Users.Where(u => u.Id == candidateAuthor + "-account")
            .ExecuteUpdateAsync(s => s.SetProperty(u => u.IsBanned, true))).ShouldBe(1);
        var hidden = seed.Prefix + "-hidden";
        db.AddRange(
            new Comment { Id = seed.Prefix + "-public", AuthorId = seed.SourceAuthor, PostId = seed.SourceId, Content = "Public" },
            new Comment { Id = hidden, AuthorId = candidateAuthor, PostId = seed.SourceId, Content = "Hidden" },
            new Comment { Id = seed.Prefix + "-reply", AuthorId = seed.SourceAuthor, PostId = seed.SourceId,
                ParentCommentId = hidden, Content = "Hidden descendant" });
        await db.SaveChangesAsync();

        var actor = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == seed.SourceAuthor);
        var post = CreatePostService(db);
        var request = new ExpertBridge.Contract.Requests.PostsCursor.PostsCursorRequest { Page = 1, PageSize = 1 };
        if (path == "search")
        {
            var accessor = new Microsoft.AspNetCore.Http.HttpContextAccessor { HttpContext = new Microsoft.AspNetCore.Http.DefaultHttpContext() };
            var user = new UserService(new AuthorizationHelper(db, accessor), db, null!, null!);
            var search = new SearchService(db, new FixedEmbedding(seed.Embedding), user, NullLogger<SearchService>.Instance,
                new SearchPostRequestValidator(), null!, null!);
            var results = (await search.SearchPosts(new SearchPostRequest { Query = "visibility", Limit = 1 })).Items;
            results.Select(p => p.Id).ShouldBe([seed.SourceId]);
            results.Single().Comments.ShouldBe(1);
        }
        else
        {
            var results = path == "cursor" ? await post.GetRecommendedPostsAsync(actor, request)
                : await post.GetRecommendedPostsOffsetPageAsync(actor, request);
            results.Posts.Select(p => p.Id).ShouldBe([seed.SourceId]);
            results.Posts.Single().Comments.ShouldBe(1);
        }
    }

    [Fact]
    public async Task VisibilityVoteRejectsPostByBannedProfileWithoutChangingExistingVote()
    {
        var seed = await SeedAsync();
        await using var db = database.CreateContext();
        db.Add(new PostVote { PostId = seed.CandidateId, ProfileId = seed.SourceAuthor, IsUpvote = true });
        await db.SaveChangesAsync();
        (await db.Profiles.Where(p => p.Id == seed.Prefix + "-author")
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true))).ShouldBe(1);
        var voter = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == seed.SourceAuthor);

        await Should.ThrowAsync<PostNotFoundException>(() => CreatePostService(db).VotePostAsync(seed.CandidateId, voter, true));

        await using var verify = database.CreateContext();
        (await verify.PostVotes.AnyAsync(v => v.PostId == seed.CandidateId && v.ProfileId == seed.SourceAuthor && v.IsUpvote))
            .ShouldBeTrue();
    }

    private static PostService CreatePostService(ExpertBridgeDbContext db) =>
        new(db, null!, null!, null!, NullLogger<PostService>.Instance, null!, null!, null!, null!);

    private sealed class FixedEmbedding(Vector embedding) : IEmbeddingService
    {
        public Task<Vector> GenerateEmbedding(string text) => Task.FromResult(embedding);
    }

    private static void AssertCandidate(JsonElement body, string id, string title, string content)
    {
        body.GetArrayLength().ShouldBe(1);
        body[0].GetProperty("postId").GetString().ShouldBe(id);
        body[0].GetProperty("title").GetString().ShouldBe(title);
        body[0].GetProperty("content").GetString().ShouldBe(content);
    }

    private ModerationContentCommand Command() => new(new ContextFactory(database), new SqlModerationMediaGate(),
        new ModerationTestObjectVerifier());

    private async Task<Guid> DeleteAsync(ContentDeletionTargetKind kind, string id)
    {
        await using var db = database.CreateContext();
        var generation = kind == ContentDeletionTargetKind.Post
            ? await db.Posts.Where(p => p.Id == id).Select(p => p.ModerationGeneration).SingleAsync()
            : await db.Comments.Where(c => c.Id == id).Select(c => c.ModerationGeneration).SingleAsync();
        var result = await ModerationTestHides.AdminAsync(database, Command(), kind, id, generation,
            TrustedModerationActor.FromAuthorizedAdmin("visibility-test-admin"));
        result.Status.ShouldBe(ModerationContentStatus.Applied);
        return result.EventId!.Value;
    }

    private async Task RestoreAsync(ContentDeletionTargetKind kind, string id, Guid deletion)
    {
        var result = await Command().RestoreAsync(kind, id, deletion,
            TrustedModerationActor.FromAuthorizedAdmin("visibility-test-admin"), "visibility-test", Guid.NewGuid());
        result.Status.ShouldBe(ModerationContentStatus.Applied);
    }

    private async Task<Seed> SeedAsync()
    {
        var prefix = Guid.NewGuid().ToString("N")[..10];
        // Give each test its own deterministic direction to avoid cross-case vector ties in the shared DB.
        var vector = new float[1024];
        var axis = Interlocked.Increment(ref _axis);
        vector[axis] = 1;
        var embedding = new Vector(vector);
        var seed = new Seed(prefix, embedding);
        await using var db = database.CreateContext();
        foreach (var id in new[] { seed.SourceAuthor, prefix + "-author" })
        {
            var user = new User { Id = id + "-account", ProviderId = id + "-provider", Email = id + "@test.io",
                Username = id, FirstName = "First", LastName = "Last" };
            db.Add(user);
            db.Add(new Profile { Id = id, UserId = user.Id, Email = user.Email, Username = id,
                FirstName = "First", LastName = "Last", UserInterestEmbedding = embedding });
        }

        db.AddRange(
            new Post { Id = seed.SourceId, AuthorId = seed.SourceAuthor, Title = "Source", Content = "Source", Embedding = embedding },
            new Post { Id = seed.CandidateId, AuthorId = prefix + "-author", Title = seed.Title, Content = seed.Body, Embedding = embedding });
        await db.SaveChangesAsync();
        return seed;
    }

    private static int _axis;

    private sealed record Seed(string Prefix, Vector Embedding)
    {
        public string SourceId => Prefix + "-source";
        public string SourceAuthor => Prefix + "-viewer";
        public string Email => SourceAuthor + "@test.io";
        public string CandidateId => Prefix + "-candidate";
        public string Title => Prefix + " old title";
        public string Body => Prefix + " old body";
    }

    private sealed class ContextFactory(PostgresFixture fixture) : IDbContextFactory<ExpertBridgeDbContext>
    {
        public ExpertBridgeDbContext CreateDbContext() => fixture.CreateContext();
    }
}
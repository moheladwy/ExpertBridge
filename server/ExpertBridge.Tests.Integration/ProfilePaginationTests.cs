using System.Text.Json;
using ExpertBridge.Core.Entities.Comments;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.CommentVotes;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Media.CommentMedia;
using ExpertBridge.Core.Entities.Media.PostMedia;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.PostVotes;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.Migrations;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Pgvector;

namespace ExpertBridge.Tests.Integration;

/// <summary>Real PostgreSQL coverage for issue #219. One seed and container are reused across cases.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class ProfilePaginationTests(ProfileHistoryFixture history, PostgresFixture database, Xunit.Abstractions.ITestOutputHelper output)
    : IClassFixture<ProfileHistoryFixture>
{
    [Theory]
    [InlineData("posts", 5)]
    [InlineData("comments", 6)]
    public async Task PagedHistory_ReturnsLastAndEmptyPagesWithProfileIsolation(string resource, int total)
    {
        await using var api = new ProfilePaginationApi(database);
        var lastPage = (total + 1) / 2;
        var last = await api.GetAsync(history.Path(resource) + $"?page={lastPage}&pageSize=2");
        last.Status.ShouldBe(200);
        last.Body.GetProperty("data").GetArrayLength().ShouldBe(total % 2 == 0 ? 2 : 1);
        var metadata = last.Body.GetProperty("pagination");
        metadata.GetProperty("currentPage").GetInt32().ShouldBe(lastPage);
        metadata.GetProperty("pageSize").GetInt32().ShouldBe(2);
        metadata.GetProperty("totalItems").GetInt32().ShouldBe(total);
        metadata.GetProperty("totalPages").GetInt32().ShouldBe(lastPage);
        metadata.GetProperty("hasNextPage").GetBoolean().ShouldBeFalse();
        metadata.GetProperty("hasPreviousPage").GetBoolean().ShouldBeTrue();
        var beyond = await api.GetAsync(history.Path(resource) + "?page=100&pageSize=2");
        beyond.Body.GetProperty("data").GetArrayLength().ShouldBe(0);
        beyond.Body.GetProperty("pagination").GetProperty("totalItems").GetInt32().ShouldBe(total);
        var empty = await api.GetAsync($"/api/profiles/{history.Id("empty")}/{resource}/paged");
        empty.Status.ShouldBe(200);
        empty.Body.GetProperty("data").GetArrayLength().ShouldBe(0);
        empty.Body.GetProperty("pagination").GetProperty("totalPages").GetInt32().ShouldBe(0);
        empty.Body.GetProperty("pagination").GetProperty("hasPreviousPage").GetBoolean().ShouldBeFalse();
        var missing = await api.GetAsync($"/api/profiles/{history.Id("missing")}/{resource}/paged");
        missing.Status.ShouldBe(404);
        var userId = await api.GetAsync($"/api/profiles/{history.Id("u-owner")}/{resource}/paged");
        userId.Status.ShouldBe(404);
        var deleted = await api.GetAsync($"/api/profiles/{history.Id("deleted")}/{resource}/paged");
        deleted.Status.ShouldBe(404);
    }

    [Theory]
    [InlineData("createdAt", "asc", "p0,p1,p2,p3,p4", "c0,c1,c2,c3,c4,c6job")]
    [InlineData("createdAt", "desc", "p3,p4,p2,p1,p0", "c6job,c3,c4,c2,c1,c0")]
    [InlineData("updatedAt", "asc", "p4,p3,p2,p1,p0", "c6job,c4,c3,c2,c1,c0")]
    [InlineData("updatedAt", "desc", "p0,p1,p2,p3,p4", "c0,c1,c2,c3,c4,c6job")]
    [InlineData("popularity", "asc", "p0,p2,p3,p4,p1", "c0,c1,c2,c3,c4,c6job")]
    [InlineData("popularity", "desc", "p1,p0,p2,p3,p4", "c0,c1,c2,c3,c4,c6job")]
    public async Task PagedHistory_SortsStablyBeforePaging(string sort, string order, string posts, string comments)
    {
        await using var api = new ProfilePaginationApi(database);
        foreach (var (resource, expected) in new[] { ("posts", posts), ("comments", comments) })
        {
            var ids = new List<string>();
            // Cross page boundaries, including a timestamp tie spanning the first two pages.
            for (var page = 1; page <= 4; page++)
            {
                var result = await api.GetAsync(history.Path(resource) + $"?page={page}&pageSize=2&sortBy={sort}&order={order}");
                result.Status.ShouldBe(200);
                ids.AddRange(result.Body.GetProperty("data").EnumerateArray().Select(c => c.GetProperty("id").GetString()!));
            }
            ids.ShouldBe(expected.Split(',').Select(history.Id));
        }
    }

    [Fact]
    public async Task PagedHistory_PreservesVisibilityFlatCommentsAndRequestingVoterPerspective()
    {
        await using var api = new ProfilePaginationApi(database);
        var comments = await api.GetAsync(history.Path("comments"), history.Email("caller"));
        comments.Status.ShouldBe(200);
        var rows = comments.Body.GetProperty("data").EnumerateArray().ToList();
        rows.Count.ShouldBe(6);
        rows.ShouldAllBe(c => c.GetProperty("replies").GetArrayLength() == 0);
        rows.ShouldAllBe(c => c.GetProperty("parentCommentId").ValueKind == JsonValueKind.Null);
        rows.ShouldAllBe(c => c.GetProperty("authorId").GetString() == history.Id("owner"));
        comments.Body.GetRawText().ShouldNotContain(history.Id("c5hidden"));
        comments.Body.GetRawText().ShouldNotContain("comment on deleted post");
        comments.Body.GetRawText().ShouldNotContain("hidden-history-media");
        rows.Single(c => c.GetProperty("id").GetString() == history.Id("c6job"))
            .GetProperty("postTitle").ValueKind.ShouldBe(JsonValueKind.Null);
        var root = rows.Single(c => c.GetProperty("id").GetString() == history.Id("c0"));
        root.GetProperty("postTitle").GetString().ShouldBe("Visible post 0");
        AssertVote(root, downvoted: true);
        root.GetProperty("medias").GetArrayLength().ShouldBe(1);
        var posts = await api.GetAsync(history.Path("posts"), history.Email("caller"));
        var post = posts.Body.GetProperty("data").EnumerateArray().Single(p => p.GetProperty("id").GetString() == history.Id("p0"));
        AssertVote(post, downvoted: true);
        post.GetProperty("medias").GetArrayLength().ShouldBe(1);
        post.GetProperty("comments").GetInt32().ShouldBe(6); // five roots + reply; deleted root and surviving child excluded
        foreach (var resource in new[] { "posts", "comments" })
        {
            var anonymous = await api.GetAsync(history.Path(resource));
            anonymous.Body.GetProperty("data").EnumerateArray().ShouldAllBe(r =>
                !r.GetProperty("isUpvoted").GetBoolean() && !r.GetProperty("isDownvoted").GetBoolean());
            var owner = await api.GetAsync(history.Path(resource), history.Email("owner"));
            owner.Body.GetProperty("data").EnumerateArray().Single(r => r.GetProperty("id").GetString() == history.Id(resource == "posts" ? "p0" : "c0"))
                .GetProperty("isUpvoted").GetBoolean().ShouldBeTrue();
            owner.CacheControl.ShouldContain("no-store");
        }
    }

    [Fact]
    public async Task ProfileSummary_IsSqlAggregatedAndIndependentOfPagesIncludingReplyReputation()
    {
        var recorder = new SqlCommandRecorder();
        await using var api = new ProfilePaginationApi(database, recorder);
        foreach (var path in new[] { $"/api/profiles/{history.Id("owner")}", "/api/profiles" })
        {
            var summary = await api.GetAsync(path, history.Email("owner"));
            summary.Status.ShouldBe(200);
            summary.Body.GetProperty("postCount").GetInt32().ShouldBe(5);
            summary.Body.GetProperty("commentCount").GetInt32().ShouldBe(6);
            summary.Body.GetProperty("postsUpvotes").GetInt32().ShouldBe(2);
            summary.Body.GetProperty("postsDownvotes").GetInt32().ShouldBe(1);
            summary.Body.GetProperty("commentsUpvotes").GetInt32().ShouldBe(2); // includes reply
            summary.Body.GetProperty("commentsDownvotes").GetInt32().ShouldBe(1);
            summary.Body.GetProperty("reputation").GetInt32().ShouldBe(1);
            summary.Body.TryGetProperty("tags", out _).ShouldBeFalse();
            await api.GetAsync(history.Path("posts") + "?page=2&pageSize=2");
            await api.GetAsync(history.Path("comments") + "?page=3&pageSize=2");
            var afterPaging = await api.GetAsync(path, history.Email("owner"));
            afterPaging.Body.GetRawText().ShouldBe(summary.Body.GetRawText());
        }
        // Profile metadata may include a profile row; vote values must always be aggregated server-side.
        recorder.Commands.Where(sql => sql.Contains("\"CommentVotes\"", StringComparison.Ordinal))
            .ShouldAllBe(sql => sql.Contains("count(", StringComparison.OrdinalIgnoreCase) || sql.Contains("sum(", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task PagedHistory_BoundsSqlBeforeCollectionExpansionAndNeverLoadsEmbeddingsOrVoteRows()
    {
        var recorder = new SqlCommandRecorder();
        await using var api = new ProfilePaginationApi(database, recorder);
        foreach (var resource in new[] { "posts", "comments" })
        {
            var isPosts = resource == "posts";
            var firstIds = isPosts ? new[] { "p3", "p4" } : new[] { "c6job", "c3" };
            var secondIds = isPosts ? new[] { "p2", "p1" } : new[] { "c4", "c2" };
            var first = await api.GetAsync(history.Path(resource) + "?page=1&pageSize=2", history.Email("caller"));
            first.Status.ShouldBe(200);
            first.Body.GetProperty("data").EnumerateArray().Select(row => row.GetProperty("id").GetString())
                .ShouldBe(firstIds.Select(history.Id));
            first.Body.GetProperty("data").EnumerateArray().ShouldAllBe(row => row.GetProperty("medias").GetArrayLength() == 0);

            recorder.Clear();
            var result = await api.GetAsync(history.Path(resource) + "?page=2&pageSize=2", history.Email("caller"));
            result.Status.ShouldBe(200);
            var rows = result.Body.GetProperty("data").EnumerateArray().ToArray();
            rows.Select(row => row.GetProperty("id").GetString()).ShouldBe(secondIds.Select(history.Id));
            rows[0].GetProperty("medias").EnumerateArray().Select(media => media.GetProperty("name").GetString()).Order()
                .ShouldBe(["boundary-1", "boundary-2", "boundary-3"]);
            rows[1].GetProperty("medias").GetArrayLength().ShouldBe(0);
            recorder.Commands.Count.ShouldBeLessThanOrEqualTo(6);
            recorder.Commands.ShouldAllBe(sql => !sql.Contains("Embedding", StringComparison.Ordinal));
            var mediaTable = resource == "posts" ? "\"PostMedias\"" : "\"CommentMedias\"";
            var pageSql = recorder.Commands.Single(sql => sql.Contains(mediaTable, StringComparison.Ordinal));
            pageSql.ShouldContain("OFFSET");
            pageSql.ShouldContain("LIMIT");
            // A limited subquery must precede the collection joins (EF may use LATERAL).
            pageSql.IndexOf("LIMIT", StringComparison.Ordinal).ShouldBeLessThan(
                pageSql.LastIndexOf(mediaTable, StringComparison.Ordinal));
            pageSql.ShouldContain("count(");
            pageSql.ShouldContain("EXISTS");
        }
    }

    [Theory]
    [InlineData("posts")]
    [InlineData("comments")]
    public async Task PagedHistory_LargeProfileDefaultsToTwentyRowsWithConstantCommandCount(string resource)
    {
        var recorder = new SqlCommandRecorder();
        await using var api = new ProfilePaginationApi(database, recorder);
        var small = await api.GetAsync(history.Path(resource));
        small.Status.ShouldBe(200);
        var smallCommandCount = recorder.Commands.Count;
        recorder.Clear();
        var large = await api.GetAsync($"/api/profiles/{history.Id("large")}/{resource}/paged");
        large.Status.ShouldBe(200);
        large.Body.GetProperty("data").GetArrayLength().ShouldBe(20);
        var metadata = large.Body.GetProperty("pagination");
        metadata.GetProperty("currentPage").GetInt32().ShouldBe(1);
        metadata.GetProperty("pageSize").GetInt32().ShouldBe(20);
        metadata.GetProperty("totalItems").GetInt32().ShouldBe(501);
        metadata.GetProperty("totalPages").GetInt32().ShouldBe(26);
        metadata.GetProperty("hasNextPage").GetBoolean().ShouldBeTrue();
        metadata.GetProperty("hasPreviousPage").GetBoolean().ShouldBeFalse();
        recorder.Commands.Count.ShouldBe(smallCommandCount);
        output.WriteLine($"{resource}, 501-item profile: command execution times {string.Join(", ", recorder.Durations.Select(d => $"{d.TotalMilliseconds:F2} ms"))}");
        recorder.Commands.ShouldAllBe(sql => !sql.Contains("Embedding", StringComparison.Ordinal));
        var mediaTable = resource == "posts" ? "\"PostMedias\"" : "\"CommentMedias\"";
        recorder.Commands.Single(sql => sql.Contains(mediaTable, StringComparison.Ordinal)).ShouldContain("LIMIT");
        var last = await api.GetAsync($"/api/profiles/{history.Id("large")}/{resource}/paged?page=26");
        last.Body.GetProperty("data").GetArrayLength().ShouldBe(1);
    }

    [Fact]
    public async Task ProfilePaginationMigration_BuildsAllIndexesConcurrentlyOutsideTransaction()
    {
        await using var db = database.CreateContext();
        var migration = new AddProfileHistoryPaginationIndexes();
        var commands = db.GetService<IMigrationsSqlGenerator>().Generate(migration.UpOperations);
        var creates = commands.Where(command => command.CommandText.StartsWith("CREATE INDEX ", StringComparison.Ordinal)).ToList();
        creates.Count.ShouldBe(4);
        creates.ShouldAllBe(command => command.TransactionSuppressed &&
            command.CommandText.StartsWith("CREATE INDEX CONCURRENTLY ", StringComparison.Ordinal));
    }

    [Fact]
    public async Task ProfilePaginationMigration_IsDiscoveredAppliedAndMatchesModel()
    {
        await using var db = database.CreateContext();
        var migrations = await db.Database.GetAppliedMigrationsAsync();
        migrations.ShouldContain("20261203170000_AddProfileHistoryPaginationIndexes");
        db.Database.HasPendingModelChanges().ShouldBeFalse();
        var indexes = await db.Database.SqlQueryRaw<string>(
            """SELECT indexname AS "Value" FROM pg_indexes WHERE tablename IN ('Posts', 'Comments')""").ToListAsync();
        foreach (var table in new[] { "Posts", "Comments" })
        foreach (var column in new[] { "CreatedAt", "UpdatedAt" })
            indexes.ShouldContain($"IX_{table}_AuthorId_{column}_Id");
    }

    private static void AssertVote(JsonElement row, bool downvoted)
    {
        row.GetProperty("upvotes").GetInt32().ShouldBe(1);
        row.GetProperty("downvotes").GetInt32().ShouldBe(1);
        row.GetProperty("isDownvoted").GetBoolean().ShouldBe(downvoted);
        row.GetProperty("isUpvoted").GetBoolean().ShouldBeFalse();
    }
}

/// <summary>Small shared read-only dataset with deleted content, another profile, a job comment and a reply.</summary>
public sealed class ProfileHistoryFixture(PostgresFixture database) : IAsyncLifetime
{
    private readonly string _prefix = Guid.NewGuid().ToString("N")[..10];
    public string Id(string suffix) => $"{_prefix}-{suffix}";
    public string Email(string suffix) => $"{_prefix}-{suffix}@test.io";
    public string Path(string resource) => $"/api/profiles/{Id("owner")}/{resource}/paged";

    public async Task InitializeAsync()
    {
        await using var db = database.CreateContext();
        foreach (var suffix in new[] { "owner", "caller", "other", "empty", "deleted", "large" })
        {
            var user = new User { Id = Id("u-" + suffix), ProviderId = Id("provider-" + suffix),
                Email = Email(suffix), Username = Id(suffix), FirstName = "First", LastName = "Last" };
            db.Add(user);
            db.Add(new Profile { Id = Id(suffix), UserId = user.Id, Email = user.Email, Username = user.Username,
                FirstName = "First", LastName = "Last", IsDeleted = suffix == "deleted",
                UserInterestEmbedding = new Vector(new float[1024]) });
        }
        for (var i = 0; i < 5; i++)
            db.Add(new Post { Id = Id("p" + i), AuthorId = Id("owner"), Title = $"Visible post {i}", Content = "post" });
        // Hidden below as a pre-audit (legacy) hide: inserting hidden content without a deletion event is rejected.
        db.Add(new Post { Id = Id("p-gone"), AuthorId = Id("owner"), Title = "PRIVATE DELETED TITLE", Content = "gone" });
        db.Add(new Post { Id = Id("p-other"), AuthorId = Id("other"), Title = "other", Content = "other" });
        db.Add(new JobPosting { Id = Id("job"), AuthorId = Id("other"), Title = "job", Content = "job", Budget = 1, Area = "Cairo" });
        for (var i = 0; i < 5; i++)
            db.Add(new Comment { Id = Id("c" + i), AuthorId = Id("owner"), PostId = Id("p0"), Content = "root" });
        // Live roots on hidden threads must not count or appear as title-less history rows.
        db.Add(new Comment { Id = Id("c5hidden"), AuthorId = Id("owner"), PostId = Id("p-gone"), Content = "comment on deleted post" });
        db.Add(new Comment { Id = Id("c6job"), AuthorId = Id("owner"), JobPostingId = Id("job"), Content = "job comment" });
        db.Add(new Comment { Id = Id("c-gone"), AuthorId = Id("owner"), PostId = Id("p0"), Content = "gone" });
        db.Add(new Comment { Id = Id("c-hidden-reply"), AuthorId = Id("other"), PostId = Id("p0"), ParentCommentId = Id("c-gone"), Content = "reply under deleted root" });
        db.Add(new Comment { Id = Id("c-reply"), AuthorId = Id("owner"), PostId = Id("p0"), ParentCommentId = Id("c0"), Content = "reply" });
        db.Add(new Comment { Id = Id("c-other"), AuthorId = Id("other"), PostId = Id("p-other"), Content = "other" });
        db.AddRange(
            new PostVote { PostId = Id("p0"), ProfileId = Id("owner"), IsUpvote = true },
            new PostVote { PostId = Id("p0"), ProfileId = Id("caller"), IsUpvote = false },
            new PostVote { PostId = Id("p1"), ProfileId = Id("owner"), IsUpvote = true },
            new CommentVote { CommentId = Id("c0"), ProfileId = Id("owner"), IsUpvote = true },
            new CommentVote { CommentId = Id("c0"), ProfileId = Id("caller"), IsUpvote = false },
            new CommentVote { CommentId = Id("c-reply"), ProfileId = Id("owner"), IsUpvote = true },
            new CommentVote { CommentId = Id("c-gone"), ProfileId = Id("owner"), IsUpvote = true },
            new CommentVote { CommentId = Id("c-hidden-reply"), ProfileId = Id("caller"), IsUpvote = false },
            new PostVote { PostId = Id("p-gone"), ProfileId = Id("owner"), IsUpvote = true },
            new PostMedia { PostId = Id("p0"), Name = "visible", Type = "image/png", Key = "visible" },
            new PostMedia { PostId = Id("p0"), Name = "deleted", Type = "image/png", Key = "gone", IsDeleted = true },
            new CommentMedia { CommentId = Id("c0"), Name = "visible", Type = "image/png", Key = "visible" },
            new CommentMedia { CommentId = Id("c5hidden"), Name = "hidden-history-media", Type = "image/png", Key = "hidden-history-media" },
            new CommentMedia { CommentId = Id("c0"), Name = "deleted", Type = "image/png", Key = "gone", IsDeleted = true });
        for (var i = 1; i <= 3; i++)
        {
            var name = $"boundary-{i}";
            db.AddRange(
                new PostMedia { PostId = Id("p2"), Name = name, Type = "image/png", Key = $"post-{name}" },
                new CommentMedia { CommentId = Id("c4"), Name = name, Type = "image/png", Key = $"comment-{name}" });
        }
        for (var i = 0; i < 501; i++)
        {
            db.Add(new Post { Id = Id($"large-p{i:D3}"), AuthorId = Id("large"), Title = "Large history", Content = "post" });
            db.Add(new Comment { Id = Id($"large-c{i:D3}"), AuthorId = Id("large"), PostId = Id("p-other"), Content = "large history comment" });
        }
        await db.SaveChangesAsync();
        (await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Post, Id("p-gone"))).ShouldBe(1);
        (await LegacyVisibility.HideAsync(db, ContentDeletionTargetKind.Comment, Id("c-gone"))).ShouldBe(1);
        var start = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        foreach (var table in new[] { "Posts", "Comments" })
        {
            var names = table == "Posts" ? new[] { "p0", "p1", "p2", "p3", "p4" }
                : new[] { "c0", "c1", "c2", "c3", "c4", "c5hidden", "c6job" };
            for (var i = 0; i < names.Length; i++)
            {
                // Raw test-only timestamp update avoids the domain tracking interceptor changing seed times.
                await db.Database.ExecuteSqlRawAsync(
                    table == "Posts"
                        ? """UPDATE "Posts" SET "CreatedAt" = {0}, "UpdatedAt" = {1} WHERE "Id" = {2}"""
                        : """UPDATE "Comments" SET "CreatedAt" = {0}, "UpdatedAt" = {1} WHERE "Id" = {2}""",
                    start.AddMinutes(i == 4 ? 3 : i), start.AddMinutes(20 - i), Id(names[i]));
            }
        }
    }

    public Task DisposeAsync() => Task.CompletedTask;
}

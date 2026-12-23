using ExpertBridge.Api.Controllers;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Requests.SearchJobPosts;
using ExpertBridge.Contract.Requests.SearchPost;
using ExpertBridge.Contract.Requests.SearchUser;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Posts;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Pgvector;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     Search continues past the first page (#480): an optional <c>page</c>, <c>X-Has-More</c> and <c>X-Next-Page</c>
///     headers, a stable order, filters on every page, and an unchanged list body for existing callers.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class SearchPagingTests(PostgresFixture database)
{
    private const int Matches = 105;
    private static int _axis = 700;

    [Fact]
    public async Task Posts_PageThroughEveryMatchWithoutDuplicatesOrGaps()
    {
        var (prefix, embedding) = Seed();
        await using (var db = database.CreateContext())
        {
            var author = Member(prefix + "-author", "Post", "Author");
            db.Add(author);
            for (var i = 0; i < Matches; i++)
                db.Add(new Post
                {
                    Id = $"{prefix}-post-{i:D3}", AuthorId = author.Id, Title = "T", Content = "C",
                    Embedding = Near(embedding, i)
                });
            await db.SaveChangesAsync();
        }

        var seen = await AllPagesAsync(async (page, ct) =>
        {
            await using var db = database.CreateContext();
            var controller = Controller(db, embedding);
            var items = await controller.SearchPosts(new SearchPostRequest { Query = "paging", Limit = 100, Page = page }, ct);
            return (items.Select(p => p.Id).ToList(), Headers(controller));
        });

        seen.Where(id => id.StartsWith(prefix, StringComparison.Ordinal)).ShouldBe(
            Enumerable.Range(0, Matches).Select(i => $"{prefix}-post-{i:D3}"));
    }

    [Fact]
    public async Task Jobs_PageThroughEveryMatch_WithTheFiltersAppliedOnEveryPage()
    {
        var (prefix, embedding) = Seed();
        await using (var db = database.CreateContext())
        {
            var author = Member(prefix + "-author", "Job", "Author");
            db.Add(author);
            for (var i = 0; i < Matches; i++)
                db.Add(Job($"{prefix}-remote-{i:D3}", author.Id, "Remote", Near(embedding, i)));
            for (var i = 0; i < 20; i++)
                db.Add(Job($"{prefix}-onsite-{i:D3}", author.Id, "Cairo", Near(embedding, i)));
            await db.SaveChangesAsync();
        }

        var seen = await AllPagesAsync(async (page, ct) =>
        {
            await using var db = database.CreateContext();
            var controller = Controller(db, embedding);
            var items = await controller.SearchJobs(
                new SearchJobPostsRequest { Query = "paging", Limit = 100, Page = page, IsRemote = true }, ct);
            return (items.Select(j => j.Id).ToList(), Headers(controller));
        });

        var mine = seen.Where(id => id.StartsWith(prefix, StringComparison.Ordinal)).ToList();
        mine.ShouldBe(Enumerable.Range(0, Matches).Select(i => $"{prefix}-remote-{i:D3}"));
    }

    [Fact]
    public async Task People_PageThroughEveryMatch()
    {
        var (prefix, _) = Seed();
        await using (var db = database.CreateContext())
        {
            for (var i = 0; i < Matches; i++)
                db.Add(Member($"{prefix}-person-{i:D3}", "Pager", "Person"));
            await db.SaveChangesAsync();
        }

        var seen = await AllPagesAsync(async (page, ct) =>
        {
            await using var db = database.CreateContext();
            var controller = Controller(db, new Vector(new float[1024]));
            var items = await controller.SearchUsers(new SearchUserRequest { Query = prefix, Limit = 100, Page = page }, ct);
            return (items.Select(u => u.Id).ToList(), Headers(controller));
        });

        seen.Where(id => id.StartsWith(prefix, StringComparison.Ordinal)).Order(StringComparer.Ordinal).ShouldBe(
            Enumerable.Range(0, Matches).Select(i => $"{prefix}-person-{i:D3}"));
    }

    [Fact]
    public async Task TheLastAllowedPage_NeverAdvertisesAPageBeyondTheCap()
    {
        var (prefix, embedding) = Seed();
        await using (var db = database.CreateContext())
        {
            var author = Member(prefix + "-author", "Post", "Author");
            db.Add(author);
            // Enough matches that page MaxPage, at one result per page, still has more after it.
            for (var i = 0; i < ExpertBridge.Contract.Responses.SearchPaging.MaxPage + 1; i++)
                db.Add(new Post
                {
                    Id = $"{prefix}-cap-{i:D4}", AuthorId = author.Id, Title = "T", Content = "C",
                    Embedding = Near(embedding, i)
                });
            await db.SaveChangesAsync();
        }

        await using var read = database.CreateContext();
        var controller = Controller(read, embedding);
        var items = await controller.SearchPosts(new SearchPostRequest
        {
            Query = "paging", Limit = 1, Page = ExpertBridge.Contract.Responses.SearchPaging.MaxPage
        });

        items.Count.ShouldBe(1);
        Headers(controller).HasMore.ShouldBe("false");
        Headers(controller).NextPage.ShouldBeNull();
    }

    [Fact]
    public async Task AFirstPageWithoutPage_IsUnchangedForExistingCallers()
    {
        var (prefix, embedding) = Seed();
        await using (var db = database.CreateContext())
        {
            var author = Member(prefix + "-author", "Post", "Author");
            db.Add(author);
            db.Add(new Post { Id = prefix + "-only", AuthorId = author.Id, Title = "T", Content = "C", Embedding = Near(embedding, 0) });
            await db.SaveChangesAsync();
        }

        await using var read = database.CreateContext();
        var controller = Controller(read, embedding);
        var items = await controller.SearchPosts(new SearchPostRequest { Query = "paging", Limit = 100 });

        items.ShouldContain(p => p.Id == prefix + "-only");
        Headers(controller).HasMore.ShouldBe("false");
        Headers(controller).NextPage.ShouldBeNull();
    }

    private static async Task<List<string>> AllPagesAsync(
        Func<int, CancellationToken, Task<(List<string> Ids, (string? HasMore, string? NextPage) Headers)>> fetch)
    {
        var all = new List<string>();
        var page = 1;
        while (true)
        {
            var (ids, headers) = await fetch(page, CancellationToken.None);
            all.AddRange(ids);
            if (page == 1)
                ids.Count.ShouldBe(100);
            if (headers.HasMore == "false")
            {
                headers.NextPage.ShouldBeNull();
                break;
            }

            headers.HasMore.ShouldBe("true");
            headers.NextPage.ShouldBe((page + 1).ToString(System.Globalization.CultureInfo.InvariantCulture));
            page++;
            page.ShouldBeLessThan(50);
        }

        all.Count.ShouldBe(all.Distinct().Count(), "a match appeared on two pages");
        return all;
    }

    private static (string? HasMore, string? NextPage) Headers(ControllerBase controller)
    {
        var headers = controller.Response.Headers;
        return (headers.TryGetValue("X-Has-More", out var more) ? more.ToString() : null,
            headers.TryGetValue("X-Next-Page", out var next) ? next.ToString() : null);
    }

    private static SearchController Controller(ExpertBridgeDbContext db, Vector embedding)
    {
        var http = new DefaultHttpContext();
        var accessor = new HttpContextAccessor { HttpContext = http };
        var user = new UserService(new AuthorizationHelper(db, accessor), db, null!, null!);
        var service = new SearchService(db, new FixedEmbedding(embedding), user, NullLogger<SearchService>.Instance,
            new SearchPostRequestValidator(), new SearchUserRequestValidator(), new SearchJobPostsRequestValidator());
        return new SearchController(service) { ControllerContext = new ControllerContext { HttpContext = http } };
    }

    private static (string Prefix, Vector Embedding) Seed()
    {
        var vector = new float[1024];
        // Two axes per test (the query axis and its tilt axis), so no test's rows match another's query.
        vector[Interlocked.Add(ref _axis, 2) % 1024] = 1;
        return ("pg" + Guid.NewGuid().ToString("N")[..10], new Vector(vector));
    }

    /// <summary>The query vector tilted a little more for each <paramref name="rank" />, so distances are distinct.</summary>
    private static Vector Near(Vector query, int rank)
    {
        var values = query.ToArray();
        var axis = Array.IndexOf(values, 1f);
        values[(axis + 1) % values.Length] = (rank + 1) * 0.002f;
        return new Vector(values);
    }

    private static Profile Member(string id, string first, string last)
    {
        var user = new User
        {
            Id = id + "-account", ProviderId = id + "-provider", Email = id + "@search.test", Username = id,
            FirstName = first, LastName = last
        };
        return new Profile
        {
            Id = id, User = user, UserId = user.Id, Email = user.Email, Username = id, FirstName = first, LastName = last
        };
    }

    private static JobPosting Job(string id, string author, string area, Vector embedding) => new()
    {
        Id = id, AuthorId = author, Title = id, Content = "C", Area = area, Budget = 100, Embedding = embedding
    };

    private sealed class FixedEmbedding(Vector embedding) : IEmbeddingService
    {
        public Task<Vector> GenerateEmbedding(string text) => Task.FromResult(embedding);
    }
}

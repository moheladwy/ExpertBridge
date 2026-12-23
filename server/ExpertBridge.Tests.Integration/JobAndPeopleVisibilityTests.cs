using System.Text.Json;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.EmbeddingService;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Requests.ApplyToJobPosting;
using ExpertBridge.Contract.Requests.JobPostingsPagination;
using ExpertBridge.Contract.Requests.SearchJobPosts;
using ExpertBridge.Contract.Requests.SearchUser;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Core.Exceptions;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pgvector;
using ZiggyCreatures.Caching.Fusion;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     Job postings and people follow the same public-visibility rule as posts (#471), and anonymous people reads
///     never carry contact data (#468).
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class JobAndPeopleVisibilityTests(PostgresFixture database)
{
    private static int _axis = 500;

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task JobByBannedAuthor_IsHiddenFromDetailFeedSimilarSuggestedAndSearch(bool banAccount)
    {
        var seed = await SeedAsync();
        await using var cacheServices = new ServiceCollection().AddFusionCache().AsHybridCache().Services
            .BuildServiceProvider();
        var cache = cacheServices.GetRequiredService<HybridCache>();
        await using var db = database.CreateContext();
        var viewer = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == seed.Viewer);
        var jobs = CreateJobService(db, cache);

        // Warm the similar/suggested caches while the author is still public.
        (await jobs.GetSimilarJobsAsync(seed.SourceJob, 5)).Select(j => j.JobPostingId).ShouldContain(seed.HiddenJob);
        (await jobs.GetSuggestedJobsAsync(viewer, 5)).Select(j => j.JobPostingId).ShouldContain(seed.HiddenJob);

        await BanAsync(seed.HiddenAuthor, banAccount);

        (await jobs.GetJobPostingByIdAsync(seed.HiddenJob, seed.Viewer)).ShouldBeNull();
        (await jobs.GetJobPostingByIdAsync(seed.VisibleJob, seed.Viewer)).ShouldNotBeNull();

        var feed = await jobs.GetRecommendedJobsOffsetPageAsync(viewer,
            new JobPostingsPaginationRequest { Page = 1, PageSize = 100 });
        feed.JobPostings.Select(j => j.Id).ShouldContain(seed.VisibleJob);
        feed.JobPostings.Select(j => j.Id).ShouldNotContain(seed.HiddenJob);

        var similar = await jobs.GetSimilarJobsAsync(seed.SourceJob, 5);
        similar.Select(j => j.JobPostingId).ShouldContain(seed.VisibleJob);
        similar.Select(j => j.JobPostingId).ShouldNotContain(seed.HiddenJob);
        (await jobs.GetSimilarJobsAsync(seed.HiddenJob, 5)).ShouldBeEmpty();

        var suggested = await jobs.GetSuggestedJobsAsync(viewer, 5);
        suggested.Select(j => j.JobPostingId).ShouldContain(seed.VisibleJob);
        suggested.Select(j => j.JobPostingId).ShouldNotContain(seed.HiddenJob);

        var found = (await CreateSearchService(db, seed.Embedding)
            .SearchJobs(new SearchJobPostsRequest { Query = "visibility", Limit = 100 })).Items;
        found.Select(j => j.Id).ShouldContain(seed.VisibleJob);
        found.Select(j => j.Id).ShouldNotContain(seed.HiddenJob);
    }

    [Fact]
    public async Task VoteAndApply_OnJobByBannedAuthor_AreRefusedWithoutWriting()
    {
        var seed = await SeedAsync();
        await BanAsync(seed.HiddenAuthor, false);
        await using var db = database.CreateContext();
        var viewer = await db.Profiles.AsNoTracking().SingleAsync(p => p.Id == seed.Viewer);
        var jobs = CreateJobService(db, null!);

        await Should.ThrowAsync<HttpNotFoundException>(() => jobs.VoteJobPostingAsync(seed.HiddenJob, viewer, true));
        await Should.ThrowAsync<HttpNotFoundException>(() => jobs.ApplyToJobPostingAsync(seed.HiddenJob, viewer,
            new ApplyToJobPostingRequest { JobPostingId = seed.HiddenJob, OfferedCost = 10, CoverLetter = "Hello" }));

        await using var verify = database.CreateContext();
        (await verify.JobPostingVotes.AnyAsync(v => v.JobPostingId == seed.HiddenJob)).ShouldBeFalse();
        (await verify.JobApplications.AnyAsync(a => a.JobPostingId == seed.HiddenJob)).ShouldBeFalse();
    }

    [Fact]
    public async Task UserSearch_SkipsBannedProfiles_AndNeitherReturnsNorMatchesContactData()
    {
        var seed = await SeedAsync();
        await BanAsync(seed.HiddenAuthor, false);
        await using var db = database.CreateContext();
        var search = CreateSearchService(db, seed.Embedding);

        var byUsername = (await search.SearchUsers(new SearchUserRequest { Query = seed.Prefix, Limit = 50 })).Items;
        byUsername.Select(u => u.Id).ShouldBe([seed.Viewer, seed.VisibleAuthor], ignoreOrder: true);
        JsonSerializer.Serialize(byUsername).ShouldNotContain("@corp.example");
        JsonSerializer.Serialize(byUsername).ShouldNotContain("+2010");

        // The email local part is unique to the visible author; contact data is not a search key.
        (await search.SearchUsers(new SearchUserRequest { Query = seed.MailToken(seed.VisibleAuthor), Limit = 50 }))
            .Items.ShouldBeEmpty();
    }

    [Fact]
    public async Task AnonymousProfileReads_CarryNoContactDataAndSkipBannedProfiles()
    {
        await SeedDecoyProfilesAsync(3);
        var seed = await SeedAsync();
        await BanAsync(seed.HiddenAuthor, false);
        await using var api = new ProfilePaginationApi(database);

        var profile = await api.GetAsync($"/api/profiles/{seed.VisibleAuthor}");
        profile.Status.ShouldBe(200);
        profile.Body.GetProperty("id").GetString().ShouldBe(seed.VisibleAuthor);
        AssertNoContactData(profile.Body);
        (await api.GetAsync($"/api/profiles/{seed.HiddenAuthor}")).Status.ShouldBe(404);

        // Suggestions are the nearest public profiles by interest embedding: the viewer's own axis puts the visible
        // and the banned author (same embedding) first, so only visibility can keep the banned one out.
        var suggested = await api.GetAsync("/api/profiles/suggested?limit=2", seed.Email(seed.Viewer));
        suggested.Status.ShouldBe(200);
        var suggestedIds = suggested.Body.EnumerateArray().Select(p => p.GetProperty("id").GetString()).ToList();
        suggestedIds.ShouldContain(seed.VisibleAuthor);
        suggestedIds.ShouldNotContain(seed.HiddenAuthor);

        foreach (var list in new[] { suggested, await api.GetAsync("/api/profiles/top-reputation?limit=5") })
        {
            list.Status.ShouldBe(200);
            list.Body.GetArrayLength().ShouldBeGreaterThan(0);
            foreach (var row in list.Body.EnumerateArray())
                AssertNoContactData(row);
        }
    }

    [Fact]
    public async Task OwnProfileRead_StillCarriesTheOwnersContactData()
    {
        var seed = await SeedAsync();
        await using var api = new ProfilePaginationApi(database);

        var own = await api.GetAsync("/api/profiles", seed.Email(seed.Viewer));

        own.Status.ShouldBe(200);
        own.Body.GetProperty("email").GetString().ShouldBe(seed.Email(seed.Viewer));
        own.Body.GetProperty("phoneNumber").GetString().ShouldBe("+2010" + seed.Prefix[..6]);
    }

    /// <summary>Profiles stored before a test's own rows, with interests far from every test axis.</summary>
    private async Task SeedDecoyProfilesAsync(int count)
    {
        var far = new float[1024];
        far[0] = -1;
        await using var db = database.CreateContext();
        for (var i = 0; i < count; i++)
        {
            var id = "decoy-" + Guid.NewGuid().ToString("N")[..12];
            var user = new User { Id = id + "-account", ProviderId = id + "-provider", Email = id + "@decoy.test",
                Username = id, FirstName = "Decoy", LastName = "Profile" };
            db.Add(user);
            db.Add(new Profile { Id = id, UserId = user.Id, Email = user.Email, Username = id, FirstName = "Decoy",
                LastName = "Profile", UserInterestEmbedding = new Vector(far) });
            await db.SaveChangesAsync();
        }
    }

    private static void AssertNoContactData(JsonElement profile)
    {
        profile.TryGetProperty("email", out _).ShouldBeFalse();
        profile.TryGetProperty("phoneNumber", out _).ShouldBeFalse();
        profile.TryGetProperty("userId", out _).ShouldBeFalse();
    }

    private async Task BanAsync(string profileId, bool account)
    {
        await using var db = database.CreateContext();
        if (account)
            (await db.Users.Where(u => u.Id == profileId + "-account")
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.IsBanned, true))).ShouldBe(1);
        else
            (await db.Profiles.Where(p => p.Id == profileId)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsBanned, true))).ShouldBe(1);
    }

    private static JobPostingService CreateJobService(ExpertBridgeDbContext db, HybridCache cache) =>
        new(db, null!, null!, null!, cache, NullLogger<JobPostingService>.Instance, null!, null!, null!,
            new ApplyToJobPostingRequestValidator());

    private static SearchService CreateSearchService(ExpertBridgeDbContext db, Vector embedding)
    {
        var accessor = new HttpContextAccessor { HttpContext = new DefaultHttpContext() };
        var user = new UserService(new AuthorizationHelper(db, accessor), db, null!, null!);
        return new SearchService(db, new FixedEmbedding(embedding), user, NullLogger<SearchService>.Instance,
            null!, new SearchUserRequestValidator(), new SearchJobPostsRequestValidator());
    }

    private async Task<Seed> SeedAsync()
    {
        var prefix = Guid.NewGuid().ToString("N")[..10];
        var vector = new float[1024];
        vector[Interlocked.Increment(ref _axis)] = 1;
        var seed = new Seed(prefix, new Vector(vector));
        await using var db = database.CreateContext();
        foreach (var id in new[] { seed.Viewer, seed.VisibleAuthor, seed.HiddenAuthor })
        {
            var email = seed.Email(id);
            var user = new User { Id = id + "-account", ProviderId = id + "-provider", Email = email,
                Username = id, FirstName = "First", LastName = "Last" };
            db.Add(user);
            db.Add(new Profile { Id = id, UserId = user.Id, Email = email, Username = id, FirstName = "First",
                LastName = "Last", PhoneNumber = "+2010" + prefix[..6], UserInterestEmbedding = seed.Embedding });
        }

        db.AddRange(
            Job(seed.SourceJob, seed.Viewer, seed.Embedding),
            Job(seed.VisibleJob, seed.VisibleAuthor, seed.Embedding),
            Job(seed.HiddenJob, seed.HiddenAuthor, seed.Embedding));
        await db.SaveChangesAsync();
        return seed;
    }

    private static JobPosting Job(string id, string author, Vector embedding) => new()
    {
        Id = id, AuthorId = author, Title = id + " title", Content = id + " content", Area = "Cairo", Budget = 100,
        Embedding = embedding
    };

    private sealed class FixedEmbedding(Vector embedding) : IEmbeddingService
    {
        public Task<Vector> GenerateEmbedding(string text) => Task.FromResult(embedding);
    }

    private sealed record Seed(string Prefix, Vector Embedding)
    {
        public string Viewer => Prefix + "-viewer";
        public string VisibleAuthor => Prefix + "-visible";
        public string HiddenAuthor => Prefix + "-hidden";
        public string SourceJob => Prefix + "-source-job";
        public string VisibleJob => Prefix + "-visible-job";
        public string HiddenJob => Prefix + "-hidden-job";
        public string MailToken(string id) => "m" + id.Replace("-", "", StringComparison.Ordinal) + "q";
        public string Email(string id) => MailToken(id) + "@corp.example";
    }
}

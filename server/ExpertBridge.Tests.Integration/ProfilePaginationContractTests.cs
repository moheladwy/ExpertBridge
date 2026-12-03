namespace ExpertBridge.Tests.Integration;

/// <summary>Exercises invalid query binding through MVC before any database access.</summary>
public sealed class ProfilePaginationContractTests
{
    [Theory]
    [InlineData("page=0")]
    [InlineData("page=-1")]
    [InlineData("page=2147483648")]
    [InlineData("page=2147483647&pageSize=100")]
    [InlineData("page=hello")]
    [InlineData("page=")]
    [InlineData("pageSize=0")]
    [InlineData("pageSize=101")]
    [InlineData("pageSize=2147483648")]
    [InlineData("sortBy=unknown")]
    [InlineData("sortBy=")]
    [InlineData("order=up")]
    [InlineData("order=")]
    public async Task PagedRoutes_InvalidQuery_Return400BeforeDatabaseAccess(string query)
    {
        await using var api = new ProfilePaginationApi();
        foreach (var resource in new[] { "posts", "comments" })
        {
            var result = await api.GetAsync($"/api/profiles/profile-id/{resource}/paged?{query}");
            result.Status.ShouldBe(400);
        }
    }
}

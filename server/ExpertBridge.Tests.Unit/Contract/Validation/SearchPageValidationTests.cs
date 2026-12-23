using ExpertBridge.Contract.Requests.SearchJobPosts;
using ExpertBridge.Contract.Requests.SearchPost;
using ExpertBridge.Contract.Requests.SearchUser;
using ExpertBridge.Contract.Responses;

namespace ExpertBridge.Tests.Unit.Contract.Validation;

/// <summary>The optional search <c>page</c> (#480): omitted or 1..<see cref="SearchPaging.MaxPage" />.</summary>
public sealed class SearchPageValidationTests
{
    [Theory]
    [InlineData(null, true)]
    [InlineData(1, true)]
    [InlineData(SearchPaging.MaxPage, true)]
    [InlineData(0, false)]
    [InlineData(-1, false)]
    [InlineData(SearchPaging.MaxPage + 1, false)]
    public async Task Page_IsOptionalAndBounded_OnEverySearch(int? page, bool valid)
    {
        var posts = await new SearchPostRequestValidator().TestValidateAsync(
            new SearchPostRequest { Query = "query", Page = page });
        var users = await new SearchUserRequestValidator().TestValidateAsync(
            new SearchUserRequest { Query = "query", Page = page });
        var jobs = await new SearchJobPostsRequestValidator().TestValidateAsync(
            new SearchJobPostsRequest { Query = "query", Page = page });

        foreach (var errors in new[] { posts.Errors, users.Errors, jobs.Errors })
            errors.Any(e => e.PropertyName == "Page").ShouldBe(!valid);
    }
}

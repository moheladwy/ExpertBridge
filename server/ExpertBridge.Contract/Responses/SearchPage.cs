namespace ExpertBridge.Contract.Responses;

/// <summary>
///     One page of search results (#480). The endpoints return <see cref="Items" /> as the body and report
///     <see cref="HasMore" /> in the <c>X-Has-More</c> and <c>X-Next-Page</c> headers.
/// </summary>
/// <typeparam name="T">The result type.</typeparam>
/// <param name="Items">The results on this page, best match first.</param>
/// <param name="Page">The 1-based page number.</param>
/// <param name="HasMore">Whether another page has results.</param>
public sealed record SearchPage<T>(List<T> Items, int Page, bool HasMore);

/// <summary>Paging limits shared by the search requests.</summary>
public static class SearchPaging
{
    /// <summary>The highest page a search accepts.</summary>
    public const int MaxPage = 1000;
}

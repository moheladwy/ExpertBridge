namespace ExpertBridge.Contract.Responses;

/// <summary>A bounded page of data with metadata for the complete matching history.</summary>
public sealed record PagedResponse<T>(IReadOnlyList<T> Data, PaginationResponse Pagination);

/// <summary>One-based offset pagination metadata. Empty histories have zero total pages.</summary>
public sealed record PaginationResponse(int CurrentPage, int PageSize, int TotalItems)
{
    /// <summary>Gets the number of pages, rounded up without integer overflow.</summary>
    public int TotalPages => (int)(((long)TotalItems + PageSize - 1) / PageSize);

    /// <summary>Gets whether another page follows this one.</summary>
    public bool HasNextPage => CurrentPage < TotalPages;

    /// <summary>Gets whether a preceding page can be requested.</summary>
    public bool HasPreviousPage => CurrentPage > 1;
}

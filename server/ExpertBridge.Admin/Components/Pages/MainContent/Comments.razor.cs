// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Admin.Services;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Components;
using Microsoft.EntityFrameworkCore;
using Radzen;

namespace ExpertBridge.Admin.Components.Pages.MainContent;

public partial class Comments : ComponentBase
{
    private readonly int pageSize = 4;

    private List<CommentResponse> comments = [];
    private int count;
    private List<CommentResponse>? filteredComments;
    private int filteredCount;
    private List<CommentResponse> pagedComments = [];

    // Search properties
    private string searchText = string.Empty;

    [Inject] private IDbContextFactory<ExpertBridgeDbContext> DbFactory { get; set; } = default!;

    private int displayedCount
    {
        get { return string.IsNullOrWhiteSpace(searchText) ? count : filteredCount; }
    }

    private string pagingSummaryFormat
    {
        get
        {
            return string.IsNullOrWhiteSpace(searchText)
                ? "Displaying page {0} of {1} <b>(total {2} comments)</b>"
                : "Displaying page {0} of {1} <b>({2} comments found, {3} total)</b>";
        }
    }

    protected override async Task OnInitializedAsync()
    {
        await LoadCommentsAsync();
    }

    private async Task LoadCommentsAsync()
    {
        await using var db = await DbFactory.CreateDbContextAsync();
        comments = (await AdminPublicComments.ReadAsync(db))
            .OrderByDescending(row => row.CreatedAt).ThenBy(row => row.Id, StringComparer.Ordinal).ToList();
        filteredComments = GetFilteredComments();
        filteredCount = filteredComments.Count;

        count = comments.Count;
        UpdatePaged(0, pageSize);
    }

    private void UpdatePaged(int skip, int take)
    {
        var sourceList = string.IsNullOrWhiteSpace(searchText) ? comments : filteredComments ?? comments;
        pagedComments = sourceList
            .Skip(skip)
            .Take(take)
            .ToList();
    }

    private async Task PageChanged(PagerEventArgs args)
    {
        await LoadCommentsAsync();
        UpdatePaged(args.Skip, args.Top);
    }

    private List<CommentResponse> GetFilteredComments()
    {
        if (string.IsNullOrWhiteSpace(searchText))
        {
            return comments;
        }

        return comments.Where(c => CommentMatchesSearch(c, searchText)).ToList();
    }

    private static bool CommentMatchesSearch(CommentResponse comment, string searchTerm)
    {
        // Check if this comment matches
        if (CommentFieldsMatch(comment, searchTerm))
        {
            return true;
        }

        // Recursively check replies
        if (comment.Replies != null && comment.Replies.Any(reply => CommentMatchesSearch(reply, searchTerm)))
        {
            return true;
        }

        return false;
    }

    private static bool CommentFieldsMatch(CommentResponse comment, string searchTerm)
    {
        return (comment.Id?.Contains(searchTerm, StringComparison.OrdinalIgnoreCase) ?? false) ||
               (comment.Content?.Contains(searchTerm, StringComparison.OrdinalIgnoreCase) ?? false) ||
               (comment.Author?.Username?.Contains(searchTerm, StringComparison.OrdinalIgnoreCase) ?? false) ||
               (comment.Author?.FirstName?.Contains(searchTerm, StringComparison.OrdinalIgnoreCase) ?? false) ||
               (comment.Author?.LastName?.Contains(searchTerm, StringComparison.OrdinalIgnoreCase) ?? false) ||
               (comment.PostId?.Contains(searchTerm, StringComparison.OrdinalIgnoreCase) ?? false) ||
               (comment.JobPostingId?.Contains(searchTerm, StringComparison.OrdinalIgnoreCase) ?? false);
    }

    private async Task OnSearchChanged(string value)
    {
        searchText = value;
        await LoadCommentsAsync();
    }

    private async Task ClearSearch()
    {
        searchText = string.Empty;
        await LoadCommentsAsync();
    }
}

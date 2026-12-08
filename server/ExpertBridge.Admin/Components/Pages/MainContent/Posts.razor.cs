// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Admin.Services;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Components;
using Microsoft.EntityFrameworkCore;
using Radzen;

namespace ExpertBridge.Admin.Components.Pages.MainContent;

public partial class Posts : ComponentBase
{
    private readonly int pageSize = 4;
    private int count;
    private int loadVersion;
    private List<PostResponse> pagedPosts = [];

    // Search properties
    private string searchText = string.Empty;

    [Inject] private IDbContextFactory<ExpertBridgeDbContext> DbFactory { get; set; } = default!;

    private int displayedCount => count;

    private int filteredCount => count;

    private string pagingSummaryFormat
    {
        get
        {
            return string.IsNullOrWhiteSpace(searchText)
                ? "Displaying page {0} of {1} <b>(total {2} posts)</b>"
                : "Displaying page {0} of {1} <b>({2} posts found)</b>";
        }
    }

    protected override Task OnInitializedAsync() => LoadPageAsync(0);

    // Only the requested page of effectively public posts is read; the count and search run in PostgreSQL.
    private async Task LoadPageAsync(int skip)
    {
        var version = ++loadVersion;
        await using var db = await DbFactory.CreateDbContextAsync();
        var page = await AdminPublicPosts.ReadPageAsync(db, searchText, skip, pageSize);
        if (version != loadVersion) return;
        pagedPosts = page.Items;
        count = page.Total;
    }

    private Task PageChanged(PagerEventArgs args) => LoadPageAsync(args.Skip);

    private Task OnSearchChanged(string value)
    {
        searchText = value;
        return LoadPageAsync(0);
    }

    private Task ClearSearch()
    {
        searchText = string.Empty;
        return LoadPageAsync(0);
    }
}

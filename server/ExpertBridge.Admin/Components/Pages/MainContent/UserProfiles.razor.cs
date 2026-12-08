// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Admin.Services;
using ExpertBridge.Contract.Responses;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Authorization;

namespace ExpertBridge.Admin.Components.Pages.MainContent;

/// <summary>
///     UserProfiles page displays all user profiles with pagination support.
/// </summary>
public partial class UserProfiles : ComponentBase
{
    private readonly int[] pageSizeOptions = [3, 6, 9, 12, 18, 24];

    // Pagination properties
    private int currentPage;
    private int filteredCount;
    private List<ProfileResponse> filteredProfiles = [];
    private bool isLoading = true;
    private List<ProfileResponse> pagedProfiles = [];
    private int pageSize = 3; // 3 columns x 3 rows

    private List<ProfileResponse> profiles = [];

    // Search properties
    private string searchText = string.Empty;
    private int totalProfiles;

    private bool accessDenied;

    private int displayedProfileCount
    {
        get { return string.IsNullOrWhiteSpace(searchText) ? totalProfiles : filteredCount; }
    }

    private int totalPages
    {
        get { return (int)Math.Ceiling((double)displayedProfileCount / pageSize); }
    }

    [Inject] private AdminUserProfiles Profiles { get; set; } = default!;

    [Inject] private AdminModerationAccess Access { get; set; } = default!;

    [Inject] private AuthenticationStateProvider AuthenticationState { get; set; } = default!;

    protected override async Task OnInitializedAsync()
    {
        await LoadProfilesAsync();
        await base.OnInitializedAsync();
    }

    private async Task LoadProfilesAsync()
    {
        try
        {
            isLoading = true;
            var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            var loaded = await Profiles.ReadAsync(caller);
            if (loaded is null)
            {
                Deny();
                return;
            }

            profiles = loaded;
            totalProfiles = loaded.Count;
            filteredProfiles = GetFilteredProfiles();
            filteredCount = filteredProfiles.Count;
            UpdatePagedProfiles();
        }
        finally
        {
            isLoading = false;
        }
    }

    /// <summary>Paging and search reuse rows held in the circuit, so recheck the grant before showing more of them.</summary>
    private async Task<bool> StillAuthorizedAsync()
    {
        var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
        if (await Access.GetAuthorizedIdAsync(caller) is not null) return true;
        Deny();
        return false;
    }

    private void Deny()
    {
        accessDenied = true;
        profiles = [];
        filteredProfiles = [];
        pagedProfiles = [];
        totalProfiles = 0;
        filteredCount = 0;
    }

    private List<ProfileResponse> GetFilteredProfiles()
    {
        if (string.IsNullOrWhiteSpace(searchText))
        {
            return profiles;
        }

        return profiles.Where(p =>
            (p.FirstName?.Contains(searchText, StringComparison.OrdinalIgnoreCase) ?? false) ||
            (p.LastName?.Contains(searchText, StringComparison.OrdinalIgnoreCase) ?? false) ||
            (p.Username?.Contains(searchText, StringComparison.OrdinalIgnoreCase) ?? false) ||
            (p.Email?.Contains(searchText, StringComparison.OrdinalIgnoreCase) ?? false) ||
            (p.JobTitle?.Contains(searchText, StringComparison.OrdinalIgnoreCase) ?? false) ||
            (p.Bio?.Contains(searchText, StringComparison.OrdinalIgnoreCase) ?? false) ||
            (p.Skills?.Any(s => s.Contains(searchText, StringComparison.OrdinalIgnoreCase)) ?? false)
        ).ToList();
    }

    private async Task OnSearchChanged(string value)
    {
        if (!await StillAuthorizedAsync()) return;
        searchText = value;
        filteredProfiles = GetFilteredProfiles();
        filteredCount = filteredProfiles.Count;
        currentPage = 0; // Reset to first page when search changes
        UpdatePagedProfiles();
    }

    private Task ClearSearch() => OnSearchChanged(string.Empty);

    private void UpdatePagedProfiles()
    {
        var source = string.IsNullOrWhiteSpace(searchText) ? profiles : filteredProfiles;
        pagedProfiles = source
            .Skip(currentPage * pageSize)
            .Take(pageSize)
            .ToList();
    }

    private async Task OnPageChanged(int pageIndex)
    {
        if (!await StillAuthorizedAsync()) return;
        currentPage = pageIndex;
        UpdatePagedProfiles();
    }

    private async Task OnPageSizeChanged(object value)
    {
        if (!await StillAuthorizedAsync()) return;
        if (value is int newPageSize)
        {
            pageSize = newPageSize;
            currentPage = 0; // Reset to first page when page size changes
            UpdatePagedProfiles();
        }
    }

    private async Task RefreshData()
    {
        currentPage = 0;
        await LoadProfilesAsync();
    }
}

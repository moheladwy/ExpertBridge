// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Admin.Services;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Components;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Components.SubModules;

/// <summary>
///     This is the code-behind file for the JobPost component.
/// </summary>
public partial class JobPost : ComponentBase
{
    private readonly IDbContextFactory<ExpertBridgeDbContext> _dbFactory;
    private List<CommentResponse>? _comments;
    private bool _loadingComments;
    private bool _showComments;

    public JobPost(IDbContextFactory<ExpertBridgeDbContext> dbFactory)
    {
        _dbFactory = dbFactory;
    }

    /// <summary>
    ///     The job posting data to be displayed in the component.
    /// </summary>
    [Parameter]
    public JobPostingResponse? JobPostingResponse { get; set; }

    [Parameter] public bool ShowCommentButton { get; set; } = true;

    private async Task ToggleCommentsAsync()
    {
        if (!ShowCommentButton) return;
        _comments = null;
        _showComments = !_showComments;

        // Load comments if showing and not already loaded
        if (_showComments && _comments == null && JobPostingResponse != null)
        {
            await LoadCommentsAsync();
        }
    }

    private async Task LoadCommentsAsync()
    {
        if (JobPostingResponse == null)
        {
            return;
        }

        _loadingComments = true;
        StateHasChanged();

        try
        {
            var threadId = JobPostingResponse.Id;
            await using var db = await _dbFactory.CreateDbContextAsync();
            _comments = await AdminPublicComments.ReadAsync(db, c => c.JobPostingId == threadId);
        }
#pragma warning disable CA1031
        catch
#pragma warning restore CA1031
        {
            _comments = [];
        }
        finally
        {
            _loadingComments = false;
            StateHasChanged();
        }
    }
}
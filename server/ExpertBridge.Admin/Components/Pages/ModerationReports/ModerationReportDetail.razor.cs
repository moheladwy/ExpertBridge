// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Admin.Services;
using ExpertBridge.Contract.Queries;
using ExpertBridge.Contract.Responses;
using ExpertBridge.Core.Entities;
using ExpertBridge.Core.Entities.JobPostings;
using ExpertBridge.Core.Entities.ModerationReports;
using ExpertBridge.Data.DatabaseContexts;
using ExpertBridge.Notifications;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Authorization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Hybrid;
using Radzen;

namespace ExpertBridge.Admin.Components.Pages.ModerationReports;

public partial class ModerationReportDetail : ComponentBase
{
    private bool _isLoading = true;
    private bool _denied;
    private bool _updating;
    private int _loadVersion;
    private JobPostingResponse? _jobPostingResponse;
    private ModerationReport? _report;
    private AdminReportRestoreCandidate? _restoreCandidate;
    private AdminReportDeleteCandidate? _deleteCandidate;
    private AdminReportResolveCandidate? _resolveCandidate;
    private PublicPreview? _preview;

    [Parameter] public required string Id { get; set; }
    [Inject] private IDbContextFactory<ExpertBridgeDbContext> DbFactory { get; set; } = default!;
    [Inject] private AdminModerationAccess Access { get; set; } = default!;
    [Inject] private AuthenticationStateProvider AuthenticationState { get; set; } = default!;
    [Inject] private HybridCache Cache { get; set; } = default!;
    [Inject] private DialogService DialogService { get; set; } = default!;
    [Inject] private NotificationService NotificationService { get; set; } = default!;
    [Inject] private NavigationManager NavigationManager { get; set; } = default!;
    [Inject] private ILogger<ModerationReportDetail> Logger { get; set; } = default!;
    [Inject] private NotificationFacade NotificationFacade { get; set; } = default!;
    [Inject] private ModerationReportService ModerationReportService { get; set; } = default!;
    [Inject] private AdminContentRestore ContentRestore { get; set; } = default!;
    [Inject] private AdminReportedContentDelete ContentDelete { get; set; } = default!;
    [Inject] private AdminReportResolution ReportResolution { get; set; } = default!;

    protected override Task OnParametersSetAsync() => LoadReportAsync();

    private async Task LoadReportAsync()
    {
        var version = ++_loadVersion;
        var id = Id;
        _isLoading = true;
        _report = null;
        _jobPostingResponse = null;
        _restoreCandidate = null;
        _deleteCandidate = null;
        _resolveCandidate = null;
        _preview = null;
        try
        {
            var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
            var restore = await ModerationReportService.ReadRestoreCandidateAsync(caller, id);
            var delete = await ModerationReportService.ReadDeleteCandidateAsync(caller, id);
            var resolve = await ModerationReportService.ReadResolveCandidateAsync(caller, id);
            if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
            await using var db = await DbFactory.CreateDbContextAsync();
            var stamp = db.Database.SqlQuery<ReportReviewStamp>($"""
                SELECT "Id", xmin::text AS "Revision" FROM "ModerationReports" WHERE "Id" = {id}
                """);
            var shown = await (from r in db.ModerationReports.AsNoTracking()
                join s in stamp on r.Id equals s.Id
                select new { s.Revision, Report = new ModerationReport
                {
                    Id = r.Id, ContentType = r.ContentType, ContentId = r.ContentId, AuthorId = r.AuthorId,
                    ReportedBy = r.ReportedBy, IsResolved = r.IsResolved, IsNegative = r.IsNegative,
                    CreatedAt = r.CreatedAt, LastModified = r.LastModified,
                    Reason = r.ContentType == ContentTypes.JobPosting ? r.Reason : string.Empty,
                    Toxicity = r.Toxicity, SevereToxicity = r.SevereToxicity, Obscene = r.Obscene, Threat = r.Threat,
                    Insult = r.Insult, IdentityAttack = r.IdentityAttack, SexualExplicit = r.SexualExplicit
                }}).SingleOrDefaultAsync();
            var report = shown?.Report;
            JobPostingResponse? job = null;
            if (report?.ContentType == ContentTypes.JobPosting)
            {
                if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
                var jobPost = await db.JobPostings.IgnoreQueryFilters().FullyPopulatedJobPostingQuery()
                    .FirstOrDefaultAsync(j => j.Id == report.ContentId);
                job = jobPost?.SelectJopPostingResponseFromFullJobPosting(report.AuthorId);
            }
            // Text is shown only while the exact reported target is effectively public (live, unbanned author,
            // visible thread and ancestry), i.e. exactly what any visitor could read. Hidden items stay metadata-only.
            PublicPreview? preview = report?.ContentType switch
            {
                ContentTypes.Post => await db.PublicPosts().Where(p => p.Id == report.ContentId && p.AuthorId == report.AuthorId)
                    .Select(p => new PublicPreview(p.Title, p.Content)).SingleOrDefaultAsync(),
                ContentTypes.Comment => await db.PublicComments().Where(c => c.Id == report.ContentId && c.AuthorId == report.AuthorId)
                    .Select(c => new PublicPreview(null, c.Content)).SingleOrDefaultAsync(),
                _ => null
            };
            if (version != _loadVersion) return;
            if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
            if (version != _loadVersion) return;
            _denied = false;
            _report = report;
            _jobPostingResponse = job;
            _preview = preview;
            if (shown is not null)
            {
                // Attach only the action whose report revision matches the fields actually displayed. The
                // handler uses that same captured review rather than loading a newer one after confirmation.
                _restoreCandidate = restore?.Revision == shown.Revision ? restore : null;
                _deleteCandidate = delete?.Revision == shown.Revision ? delete : null;
                _resolveCandidate = resolve?.Revision == shown.Revision ? resolve : null;
            }
        }
        finally { if (version == _loadVersion) _isLoading = false; }
    }

    private async Task DeleteReportedContentAsync(AdminReportDeleteCandidate reviewed)
    {
        if (_updating || reviewed.ReportId != Id || _deleteCandidate != reviewed) return;
        _updating = true;
        try
        {
            var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
            if (await DialogService.Confirm("Hide this reviewed item from public view, resolve this report as a violation, and notify its author?",
                    "Confirm moderation deletion") != true || reviewed.ReportId != Id || _deleteCandidate != reviewed) return;

            caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            var result = await ContentDelete.DeleteAsync(caller, reviewed);
            if (result.StatusCode == 403) { Deny(); return; }
            if (result.StatusCode == 204)
                ShowNotification(NotificationSeverity.Success, "Content deleted", "The linked report was resolved.");
            else
                ShowNotification(NotificationSeverity.Warning, "Deletion not applied", result.Code switch
                {
                    "manual_delete_disabled" => "Manual deletion is disabled.",
                    "moderation_rate_limited" => "Too many moderation attempts. Try again shortly.",
                    _ => "The report or content is no longer eligible. Review the current state before retrying."
                });
            await LoadReportAsync();
        }
        finally { _updating = false; }
    }

    private async Task RestoreReportedContentAsync(AdminReportRestoreCandidate expected)
    {
        if (_updating || expected.ReportId != Id || _restoreCandidate != expected) return;
        _updating = true;
        try
        {
            var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
            if (await DialogService.Confirm("Restore this exact deletion and resolve its linked report?", "Confirm restoration") != true
                || expected.ReportId != Id || _restoreCandidate != expected) return;

            caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            var result = await ContentRestore.RestoreReportedAsync(caller, expected);
            if (result.StatusCode == 403) { Deny(); return; }
            if (result.StatusCode == 204)
                ShowNotification(NotificationSeverity.Success, "Content restored", "The linked report was resolved.");
            else
                ShowNotification(NotificationSeverity.Warning, "Restore not applied", result.Code!);
            await LoadReportAsync();
        }
        finally { _updating = false; }
    }

    private async Task ResolveReportAsync(AdminReportResolveCandidate reviewed)
    {
        if (_updating || reviewed.ReportId != Id || _resolveCandidate != reviewed) return;
        _updating = true;
        try
        {
            var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
            if (await DialogService.Confirm("Resolve this report without changing the content or its visibility?",
                    "Confirm report resolution") != true || reviewed.ReportId != Id || _resolveCandidate != reviewed) return;

            caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            var result = await ReportResolution.ResolveAsync(caller, reviewed);
            if (result.StatusCode == 403) { Deny(); return; }
            if (result.StatusCode == 204)
                ShowNotification(NotificationSeverity.Success, "Report resolved", "The content was not changed.");
            else
                ShowNotification(NotificationSeverity.Warning, "Report not resolved", result.Code == "moderation_rate_limited"
                    ? "Too many moderation attempts. Try again shortly."
                    : "The report changed after review. Review the current state before retrying.");
            await LoadReportAsync();
        }
        finally { _updating = false; }
    }

    private async Task UpdateJobReportAsync(ModerationReport expected, bool toggleFlag)
    {
        if (_updating || expected.Id != Id || expected.ContentType != ContentTypes.JobPosting) return;
        _updating = true;
        var job = _jobPostingResponse;
        try
        {
            var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            if (await Access.GetAuthorizedIdAsync(caller) is null) { Deny(); return; }
            if (toggleFlag && await DialogService.Confirm(expected.IsNegative
                    ? "Mark this job posting clean and restore it?" : "Flag and hide this job posting?", "Confirm") != true) return;
            if (Id != expected.Id) return;
            caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            var result = await ModerationReportService.UpdateJobReportAsync(caller, expected, toggleFlag);
            if (result == JobReportChange.Denied) { Deny(); return; }
            if (result == JobReportChange.Blocked)
            {
                ShowNotification(NotificationSeverity.Warning, "Report changed", "Reloaded the current report state.");
            }
            else if (toggleFlag)
            {
                if (result == JobReportChange.Restored && job is not null)
                    await NotificationFacade.NotifyPostRestoredAsync(new JobPosting
                    {
                        Id = job.Id, AuthorId = expected.AuthorId, Title = job.Title, Content = job.Content
                    }, expected);
                await Cache.RemoveAsync("admin:job-posts:all");
                await Cache.RemoveAsync("deleted-job-posts");
            }
        }
        catch (Exception ex)
        {
            Logger.LogError(ex, "Error updating JobPosting report {ReportId}", expected.Id);
            ShowNotification(NotificationSeverity.Error, "Error", "Failed to update the job posting report.");
        }
        finally { _updating = false; }
        await LoadReportAsync();
    }

    private void Deny()
    {
        _denied = true;
        _report = null;
        _jobPostingResponse = null;
        _restoreCandidate = null;
        _deleteCandidate = null;
        _resolveCandidate = null;
        _preview = null;
    }

    private sealed record ReportReviewStamp(string Id, string Revision);
    private sealed record PublicPreview(string? Title, string Body);

    private void NavigateBack()
    {
        NavigationManager.NavigateTo("/moderation-reports");
    }

    private static BadgeStyle GetContentTypeBadgeStyle(ContentTypes contentType)
    {
        return contentType switch
        {
            ContentTypes.Post => BadgeStyle.Success,
            ContentTypes.Comment => BadgeStyle.Info,
            ContentTypes.JobPosting => BadgeStyle.Warning,
            ContentTypes.Profile => BadgeStyle.Secondary,
            ContentTypes.Message => BadgeStyle.Primary,
            ContentTypes.Video => BadgeStyle.Danger,
            ContentTypes.Image => BadgeStyle.Light,
            ContentTypes.File => BadgeStyle.Dark,
            _ => BadgeStyle.Light
        };
    }

    private static BadgeStyle GetReportedByBadgeStyle(ReportedBy reportedBy)
    {
        return reportedBy switch
        {
            ReportedBy.Ai => BadgeStyle.Info,
            ReportedBy.User => BadgeStyle.Warning,
            ReportedBy.Admin => BadgeStyle.Danger,
            _ => BadgeStyle.Light
        };
    }

    private List<(string Name, double Value)> GetAiScores()
    {
        if (_report == null)
        {
            return [];
        }

        return
        [
            ("Toxicity", _report.Toxicity),
            ("Severe Toxicity", _report.SevereToxicity),
            ("Obscene", _report.Obscene),
            ("Threat", _report.Threat),
            ("Insult", _report.Insult),
            ("Identity Attack", _report.IdentityAttack),
            ("Sexual Explicit", _report.SexualExplicit)
        ];
    }

    private static string GetScoreColor(double score)
    {
        return score switch
        {
            < 0.3 => "var(--rz-success)",
            < 0.5 => "var(--rz-warning)",
            < 0.7 => "#ff9800", // Orange
            _ => "var(--rz-danger)"
        };
    }

    private static string GetScoreBarStyle(double score)
    {
        var color = score switch
        {
            < 0.3 => "var(--rz-success)",
            < 0.5 => "var(--rz-warning)",
            < 0.7 => "#ff9800",
            _ => "var(--rz-danger)"
        };

        return $"height: 8px; --rz-series-0: {color};";
    }

    private void ShowNotification(NotificationSeverity severity, string summary, string detail)
    {
        NotificationService.Notify(new NotificationMessage
        {
            Severity = severity, Summary = summary, Detail = detail, Duration = 4000
        });
    }
}
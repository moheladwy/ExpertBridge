// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Admin.Services;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Authorization;
using Microsoft.Extensions.Caching.Hybrid;
using Radzen;

namespace ExpertBridge.Admin.Components.SubModules;

public partial class EditTagDialog
{
    private string errorMessage = string.Empty;

    private bool isSaving;

    [Parameter] public string TagId { get; set; } = string.Empty;

    [Parameter] public string EnglishName { get; set; } = string.Empty;

    [Parameter] public string ArabicName { get; set; } = string.Empty;

    [Parameter] public string Description { get; set; } = string.Empty;

    [Inject] private AdminTagManagement Tags { get; set; } = default!;

    [Inject] private AuthenticationStateProvider AuthenticationState { get; set; } = default!;

    [Inject] private HybridCache Cache { get; set; } = default!;

    [Inject] private DialogService DialogService { get; set; } = default!;

    private async Task SaveTag()
    {
        try
        {
            isSaving = true;
            errorMessage = string.Empty;

            // Validate inputs
            if (string.IsNullOrWhiteSpace(EnglishName))
            {
                errorMessage = "English name is required.";
                return;
            }

            // The service rechecks the operator grant: a circuit keeps its principal after routing authorization.
            var caller = (await AuthenticationState.GetAuthenticationStateAsync()).User;
            var result = await Tags.UpdateAsync(caller, TagId, EnglishName, ArabicName, Description);
            if (result != AdminTagResult.Done)
            {
                errorMessage = result == AdminTagResult.Denied ? "Access denied." : "Tag not found.";
                return;
            }

            // Clear the cache
            await Cache.RemoveAsync("AllPostTags");

            // Close the dialog with success result
            DialogService.Close(true);
        }
        catch (Exception ex)
        {
            errorMessage = $"Error saving tag: {ex.Message}";
        }
        finally
        {
            isSaving = false;
        }
    }

    private void Cancel()
    {
        DialogService.Close(false);
    }
}

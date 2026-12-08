using System.Security.Claims;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Admin.Services;

internal enum AdminTagResult { Denied, NotFound, Done }

/// <summary>
///     Tag edits and deletes from the interactive dashboard. Each call rechecks the operator grant, security stamp and
///     cookie lifetime with a fresh Identity read, because a circuit keeps its principal after routing authorization.
/// </summary>
internal sealed class AdminTagManagement(AdminModerationAccess access, IDbContextFactory<ExpertBridgeDbContext> factory)
{
    internal async Task<AdminTagResult> DeleteAsync(ClaimsPrincipal caller, string tagId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        if (await access.GetAuthorizedIdAsync(caller, ct) is null) return AdminTagResult.Denied;

        await using var db = await factory.CreateDbContextAsync(ct);
        var tag = await db.Tags.Include(t => t.PostTags).Include(t => t.ProfileTags).Include(t => t.JobPostingTags)
            .AsSplitQuery().FirstOrDefaultAsync(t => t.Id == tagId, ct);
        if (tag is null) return AdminTagResult.NotFound;

        db.PostTags.RemoveRange(tag.PostTags);
        db.UserInterests.RemoveRange(tag.ProfileTags);
        db.JobPostingTags.RemoveRange(tag.JobPostingTags);
        db.Tags.Remove(tag);
        await db.SaveChangesAsync(ct);
        return AdminTagResult.Done;
    }

    internal async Task<AdminTagResult> UpdateAsync(ClaimsPrincipal caller, string tagId, string englishName, string? arabicName,
        string? description, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(caller);
        ArgumentException.ThrowIfNullOrWhiteSpace(englishName);
        if (await access.GetAuthorizedIdAsync(caller, ct) is null) return AdminTagResult.Denied;

        await using var db = await factory.CreateDbContextAsync(ct);
        var tag = await db.Tags.FirstOrDefaultAsync(t => t.Id == tagId, ct);
        if (tag is null) return AdminTagResult.NotFound;

        tag.EnglishName = englishName.Trim();
        tag.ArabicName = string.IsNullOrWhiteSpace(arabicName) ? null : arabicName.Trim();
        tag.Description = description?.Trim() ?? string.Empty; // Tags.Description is NOT NULL.
        await db.SaveChangesAsync(ct);
        return AdminTagResult.Done;
    }
}

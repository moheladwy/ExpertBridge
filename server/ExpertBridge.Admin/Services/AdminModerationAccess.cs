using System.Globalization;
using System.Security.Claims;
using ExpertBridge.Admin.Database;
using ExpertBridge.Core.Entities.ContentDeletion;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Admin.Services;

internal sealed class AdminModerationRequirement : IAuthorizationRequirement;

/// <summary>Revalidates the Identity account and the operator's grant without using circuit or EF tracking caches.</summary>
internal sealed class AdminModerationAccess(IServiceScopeFactory scopes, IConfiguration configuration,
    IOptions<IdentityOptions> options, TimeProvider clock) : AuthorizationHandler<AdminModerationRequirement>
{
    public const string Policy = "AdminModeration";
    private const string ExpiresClaim = "urn:expertbridge:admin-cookie-expires";

    internal static void RecordTicketExpiration(CookieValidatePrincipalContext context)
    {
        if (context.Principal?.Identity is not ClaimsIdentity identity || context.Properties.ExpiresUtc is not { } expiration)
            return;

        foreach (var old in identity.FindAll(ExpiresClaim).ToArray()) identity.RemoveClaim(old);
        identity.AddClaim(new Claim(ExpiresClaim, expiration.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture)));
    }

    protected override async Task HandleRequirementAsync(AuthorizationHandlerContext context, AdminModerationRequirement requirement)
    {
        if (await GetAuthorizedIdAsync(context.User, (context.Resource as HttpContext)?.RequestAborted ?? default) is not null)
            context.Succeed(requirement);
    }

    internal async Task<string?> GetAuthorizedIdAsync(ClaimsPrincipal principal, CancellationToken ct = default)
    {
        var identities = principal.Identities.Where(i => i.IsAuthenticated &&
            i.AuthenticationType == IdentityConstants.ApplicationScheme).Take(2).ToArray();
        if (identities.Length != 1) return null;

        var identity = identities[0];
        var claims = options.Value.ClaimsIdentity;
        var id = identity.FindFirst(claims.UserIdClaimType)?.Value;
        var stamp = identity.FindFirst(claims.SecurityStampClaimType)?.Value;
        var expire = identity.FindFirst(ExpiresClaim)?.Value;
        if (string.IsNullOrWhiteSpace(id) || id.Length > ContentDeletionAuditConfiguration.ActorIdMaxLength ||
            string.IsNullOrEmpty(stamp) || !long.TryParse(expire, NumberStyles.None, CultureInfo.InvariantCulture, out var expiresAt) ||
            expiresAt <= clock.GetUtcNow().ToUnixTimeSeconds() || !HasGrant(id)) return null;

        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AdminDbContext>();
        var now = clock.GetUtcNow();
        var active = await db.Users.AsNoTracking().AnyAsync(user => user.Id == id && user.SecurityStamp == stamp &&
            user.EmailConfirmed && (!user.LockoutEnabled || user.LockoutEnd == null || user.LockoutEnd <= now), ct);
        return active && HasGrant(id) ? id : null;
    }

    private bool HasGrant(string id) => configuration.GetSection("AdminModeration:ApprovedAdminIds")
        .GetChildren().Any(setting => string.Equals(setting.Value, id, StringComparison.Ordinal));
}

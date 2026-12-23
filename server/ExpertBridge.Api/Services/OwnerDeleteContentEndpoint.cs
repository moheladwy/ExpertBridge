using System.Diagnostics.CodeAnalysis;
using System.Security.Claims;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace ExpertBridge.Api.Services;

/// <summary>Shared public HTTP boundary for audited owner deletion.</summary>
public sealed class OwnerDeleteContentEndpoint(ExpertBridgeDbContext db, OwnerDeleteContentCommand command,
    IOptionsSnapshot<OwnerDeleteOptions> options, ILogger<OwnerDeleteContentEndpoint> logger)
{
    internal async Task<IActionResult> DeleteAsync(ClaimsPrincipal principal, ContentDeletionTargetKind kind, string targetId,
        CancellationToken cancellationToken)
    {
        var identity = VerifiedFirebaseIdentity.FromPrincipal(principal);
        if (identity?.IsEmailVerified != true)
        {
            // Same as EmailVerifiedMiddleware, which normally rejects this first: a generic 401 without the code.
            return new UnauthorizedResult();
        }

        var actorId = await ResolveActorAsync(identity, cancellationToken);
        if (actorId is null)
        {
            // Unresolved identity, independently of whether the target exists.
            return VerificationRequired();
        }

        var result = await command.ExecuteAsync(kind, targetId, actorId, Guid.NewGuid(), cancellationToken);
        return result switch
        {
            OwnerDeleteContentResult.NoContent or OwnerDeleteContentResult.Forbidden => new NoContentResult(),
            OwnerDeleteContentResult.OperationConflict => new ConflictResult(),
            _ => throw new InvalidOperationException("Unexpected owner deletion result.")
        };
    }

    /// <summary>
    ///     The 403 problem <c>code</c> for a valid, email-verified session that resolves to no single bound or unambiguous
    ///     account. It is a 403, not a 401: the session is fine and must not be signed out. A 401 from this endpoint is
    ///     always a missing, invalid, expired or unverified session, with no code.
    /// </summary>
    public const string VerificationRequiredCode = "account_verification_required";

    private static ObjectResult VerificationRequired()
    {
        var problem = new ProblemDetails
        {
            Status = StatusCodes.Status403Forbidden,
            Title = "Account verification required."
        };
        problem.Extensions["code"] = VerificationRequiredCode;
        return new ObjectResult(problem) { StatusCode = StatusCodes.Status403Forbidden };
    }

    /// <summary>Returns the stable application <see cref="User" /> ID, or null when the caller cannot be resolved.</summary>
    [SuppressMessage("Globalization", "CA1304:Specify CultureInfo",
        Justification = "EF translates parameterless ToLower to PostgreSQL lower for a case-insensitive email match.")]
    [SuppressMessage("Globalization", "CA1311:Specify a culture or use an invariant version",
        Justification = "Translated to SQL; see CA1304.")]
    [SuppressMessage("Globalization", "CA1308:Normalize strings to uppercase",
        Justification = "Must equal PostgreSQL lower() of the stored email; the value is a query parameter only.")]
    [SuppressMessage("Performance", "CA1862:Use the 'StringComparison' method overloads",
        Justification = "EF Core does not translate StringComparison overloads; lower() = lower() runs in PostgreSQL.")]
    private async Task<string?> ResolveActorAsync(VerifiedFirebaseIdentity identity, CancellationToken ct)
    {
        // Any binding for the exact validated pair is authoritative, including one whose user or profile is gone.
        var isBound = await db.Set<FirebaseIdentityBinding>().AnyAsync(b =>
            b.Issuer == identity.FirebaseIssuer && b.Subject == identity.FirebaseSubject, ct);
        if (isBound)
        {
            return await AuthorizationHelper.UsersBoundTo(db, identity)
                .Where(user => user.Profile != null && !user.Profile.IsDeleted)
                .Select(user => user.Id)
                .SingleOrDefaultAsync(ct);
        }

        if (!options.Value.AllowVerifiedEmailFallback || string.IsNullOrWhiteSpace(identity.FirebaseEmail))
        {
            return null;
        }

        // Legacy cutover: only the validated token's verified email claim, never request data, and never a binding.
        // Like UserService.UpdateUserAsync, count deleted accounts and case variants as collisions rather than skipping them.
        var email = identity.FirebaseEmail;
        var comparableEmail = email.ToLowerInvariant();
        var matches = await db.Users.IgnoreQueryFilters()
            .Where(user => user.Email.ToLower() == comparableEmail)
            .Select(user => new
            {
                user.Id,
                user.Email,
                user.IsDeleted,
                user.ProviderId,
                IsBound = user.FirebaseIdentityBinding != null,
                HasActiveProfile = user.Profile != null && !user.Profile.IsDeleted
            })
            .Take(2)
            .ToListAsync(ct);
        if (matches is not [{ IsDeleted: false, IsBound: false, HasActiveProfile: true } match] ||
            !string.Equals(match.Email, email, StringComparison.Ordinal) ||
            (!string.IsNullOrEmpty(match.ProviderId) &&
             !string.Equals(match.ProviderId, identity.FirebaseSubject, StringComparison.Ordinal)))
        {
            // No account, any (even deleted or case-variant) email collision, a deleted account, an inactive profile,
            // an inexact email, a legacy provider ID for another subject, or an account that must use its own binding.
            return null;
        }

        if (logger.IsEnabled(LogLevel.Information))
        {
            logger.LogInformation("Owner deletion resolved unbound user {UserId} through the verified-email fallback",
                match.Id);
        }
        return match.Id;
    }
}

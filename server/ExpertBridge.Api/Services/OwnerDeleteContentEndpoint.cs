using System.Security.Claims;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Api.Services;

/// <summary>Shared public HTTP boundary for audited owner deletion.</summary>
public sealed class OwnerDeleteContentEndpoint(ExpertBridgeDbContext db, OwnerDeleteContentCommand command)
{
    internal async Task<IActionResult> DeleteAsync(ClaimsPrincipal principal, ContentDeletionTargetKind kind, string targetId,
        CancellationToken cancellationToken)
    {
        var identity = VerifiedFirebaseIdentity.FromPrincipal(principal);
        if (identity?.IsEmailVerified != true)
        {
            return new UnauthorizedResult();
        }

        var actorId = await AuthorizationHelper.UsersBoundTo(db, identity)
            .Where(user => user.Profile != null && !user.Profile.IsDeleted)
            .Select(user => user.Id)
            .SingleOrDefaultAsync(cancellationToken);
        if (actorId is null)
        {
            // Unresolved identity, independently of whether the target exists.
            return new UnauthorizedResult();
        }

        var result = await command.ExecuteAsync(kind, targetId, actorId, Guid.NewGuid(), cancellationToken);
        return result switch
        {
            OwnerDeleteContentResult.NoContent or OwnerDeleteContentResult.Forbidden => new NoContentResult(),
            OwnerDeleteContentResult.OperationConflict => new ConflictResult(),
            _ => throw new InvalidOperationException("Unexpected owner deletion result.")
        };
    }
}
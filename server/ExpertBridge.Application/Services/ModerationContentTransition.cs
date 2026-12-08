// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Data.DatabaseContexts;

namespace ExpertBridge.Application.Services;

/// <summary>Internal actor identity supplied by trusted server code, never a request DTO.</summary>
public sealed class TrustedModerationActor
{
    private TrustedModerationActor(ContentDeletionActorType type, string id)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(id);
        if (id.Length > ContentDeletionAuditConfiguration.ActorIdMaxLength)
        {
            throw new ArgumentOutOfRangeException(nameof(id));
        }
        Type = type;
        Id = id;
    }

    /// <summary>The trusted actor type.</summary>
    public ContentDeletionActorType Type { get; }

    /// <summary>The stable Admin Identity ID or configured AI system ID.</summary>
    public string Id { get; }

    /// <summary>Use only after checking the moderator's live, provisioned permission at the host boundary.</summary>
    public static TrustedModerationActor FromAuthorizedAdmin(string identityId) => new(ContentDeletionActorType.Admin, identityId);

    /// <summary>Use only with the non-secret AI system ID from trusted server configuration, never a message field.</summary>
    public static TrustedModerationActor FromConfiguredAi(string systemId) => new(ContentDeletionActorType.Ai, systemId);
}

/// <summary>Typed internal outcomes; hosts must independently authorize the caller before invoking the command.</summary>
public enum ModerationContentStatus
{
    /// <summary>No valid outcome was assigned.</summary>
    Unspecified,
    /// <summary>This operation committed a new transition.</summary>
    Applied,
    /// <summary>The exact operation already committed and is still the relevant transition.</summary>
    Replayed,
    /// <summary>The target row does not exist.</summary>
    NotFound,
    /// <summary>The reviewed moderation generation no longer matches.</summary>
    StaleGeneration,
    /// <summary>The target is currently hidden and a new moderation delete cannot replace that decision.</summary>
    AlreadyDeleted,
    /// <summary>The supplied deletion is no longer the current decision over the same content.</summary>
    StaleDeletion,
    /// <summary>The hide was not made by this audited moderation workflow or is ineligible by actor type.</summary>
    NotRestorable,
    /// <summary>Only a trusted Admin may restore.</summary>
    UnauthorizedActor,
    /// <summary>The target's author profile or account is not active.</summary>
    AuthorUnavailable,
    /// <summary>The owning post/job or a reply ancestor is invalid, hidden or has an inactive author.</summary>
    AncestryUnavailable,
    /// <summary>The manifest, object verification, or transactional media protection for a restore could not be established.</summary>
    MediaUnavailable,
    /// <summary>This operation ID has already been used with different parameters.</summary>
    OperationConflict,
    /// <summary>The moderation message expired before its result could commit.</summary>
    Expired,
    /// <summary>The explicitly linked report is invalid or its reviewed state changed.</summary>
    ReportStateConflict
}

/// <summary>Outcome of a single transition attempt and its audit event ID when applied or replayed.</summary>
public readonly record struct ModerationContentResult(ModerationContentStatus Status, Guid? EventId = null);

/// <summary>Internal media identifier and storage key, not audit or notification data.</summary>
public sealed record ModerationAttachment(string Id, string Key);

/// <summary>Internal description of the media protection required for a transition.</summary>
public sealed record ModerationMediaTransition(ContentDeletionTargetKind Kind, string TargetId,
    ContentDeletionAction Action, Guid DeletionEventId, IReadOnlyList<ModerationAttachment> Attachments,
    IReadOnlyList<string> RequiredKeys);

/// <summary>Validates durable media protection for a restore within the command's content transaction.</summary>
/// <remarks>
/// Implementations must not commit, dispatch, or call storage inside the transaction. A hide never consults the gate:
/// it always commits and records only whether its direct attachments can be restored later.
/// </remarks>
public interface IModerationMediaGate
{
    /// <summary>Returns true only if the durable media protocol can safely allow the requested restore.</summary>
    Task<bool> CanTransitionAsync(ExpertBridgeDbContext db, ModerationMediaTransition transition,
        CancellationToken cancellationToken);
}

/// <summary>Optional read-only object existence check, invoked before a restore's content transaction begins.</summary>
/// <remarks>
/// Return false if any exact key is missing or cannot be verified in the coordinated bucket. Existence says nothing
/// about bucket privacy, replacement, or lifecycle rules; those must be enforced independently before cutover.
/// </remarks>
public interface IModerationMediaObjectVerifier
{
    /// <summary>Checks every supplied key. No writes or credential/policy changes are allowed.</summary>
    Task<bool> AllExistAsync(IReadOnlyList<string> keys, CancellationToken cancellationToken);
}

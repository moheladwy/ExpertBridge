// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

namespace ExpertBridge.Core.Entities.ContentDeletion;

/// <summary>Identifies which content table owns the target ID.</summary>
public enum ContentDeletionTargetKind
{
    /// <summary>A regular post, not a job posting.</summary>
    Post = 1,

    /// <summary>A comment on a post or job posting, including replies.</summary>
    Comment = 2
}

/// <summary>Identifies how an audited content transition was authorized.</summary>
public enum ContentDeletionActorType
{
    /// <summary>The authenticated owner of the content.</summary>
    User = 1,

    /// <summary>An automated moderation service.</summary>
    Ai = 2,

    /// <summary>An explicitly authorized administrator.</summary>
    Admin = 3
}

/// <summary>Distinguishes content transitions from imported legacy evidence.</summary>
public enum ContentDeletionAction
{
    /// <summary>An already-hidden row without reliable deletion provenance.</summary>
    LegacyUnknown = 0,

    /// <summary>A new, attributable deletion.</summary>
    Delete = 1,

    /// <summary>A restore of a specific audited deletion.</summary>
    Restore = 2
}

/// <summary>One append-only content transition. It never contains the original body or media URLs.</summary>
public sealed class ContentDeletionAuditEvent
{
    /// <summary>Reserved for the explicit Admin action on a reviewed moderation report.</summary>
    public const string ManualReportDeletionReasonCode = "admin-report-delete";

    /// <summary>The unique event ID used by current-state and restore links.</summary>
    public Guid Id { get; init; }

    /// <summary>The stable ID used to deduplicate attempts at one operation.</summary>
    public Guid OperationId { get; init; }

    /// <summary>The target namespace.</summary>
    public ContentDeletionTargetKind TargetKind { get; init; }

    /// <summary>The target identifier within its namespace.</summary>
    public required string TargetId { get; init; }

    /// <summary>The recorded action.</summary>
    public ContentDeletionAction Action { get; init; }

    /// <summary>The actor type, absent only for legacy evidence.</summary>
    public ContentDeletionActorType? ActorType { get; init; }

    /// <summary>The stable actor identifier, absent only for legacy evidence.</summary>
    public string? ActorId { get; init; }

    /// <summary>The UTC event time, which can be unknown for legacy evidence.</summary>
    public DateTime? OccurredAt { get; init; }

    /// <summary>An optional bounded reason, not the content itself.</summary>
    public string? Reason { get; init; }

    /// <summary>The exact report acted on by a manual Admin deletion, never inferred from target or time.</summary>
    public string? LinkedModerationReportId { get; init; }

    /// <summary>The revision of that report reviewed before deletion, for receipt verification and deduplication.</summary>
    public string? LinkedModerationReportRevision { get; init; }

    /// <summary>The deletion reversed by this event, populated only for a restore.</summary>
    public Guid? RestoresDeletionEventId { get; init; }
}

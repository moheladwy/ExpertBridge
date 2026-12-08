// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Interfaces;

namespace ExpertBridge.Core.Entities.ContentDeletion;

/// <summary>The current deletion projection for posts and comments; history lives in the audit store.</summary>
public interface IContentWithDeletionAudit : ISoftDeletable
{
    /// <summary>The database-maintained revision of the moderation input for this target.</summary>
    long ModerationGeneration { get; }

    /// <summary>The current deletion actor, or null for active and unattributed legacy content.</summary>
    ContentDeletionActorType? DeletedBy { get; set; }

    /// <summary>The stable identifier of the current deletion actor.</summary>
    string? DeletedByActorId { get; set; }

    /// <summary>The current optional bounded deletion reason.</summary>
    string? DeletionReason { get; set; }

    /// <summary>The attributable deletion currently in effect, if any.</summary>
    Guid? CurrentDeletionEventId { get; set; }
}

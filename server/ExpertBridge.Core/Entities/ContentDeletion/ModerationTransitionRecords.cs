// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.ContentDeletion;

/// <summary>Internal media expectations for one moderation deletion, distinct from durable audit history.</summary>
public sealed class ContentDeletionMediaManifest
{
    /// <summary>The moderation delete event, never an owner/legacy event.</summary>
    public Guid DeletionEventId { get; init; }

    /// <summary>JSON array of expected active attachment IDs and storage keys; an empty array is known-empty.</summary>
    public required string Attachments { get; init; }
}

/// <summary>A committed, content-free notification intent; the linked audit action determines the notification kind.</summary>
public sealed class ModerationTransitionIntent
{
    /// <summary>Stable intent ID and link to the exact transition to deliver.</summary>
    public Guid AuditEventId { get; init; }

    /// <summary>The application user ID obtained from the content's active author profile at commit time.</summary>
    public required string RecipientUserId { get; init; }

    /// <summary>The content generation observed immediately before the audited transition.</summary>
    public long ObservedGeneration { get; init; }
}

/// <summary>Mappings for the operational records of a moderation transition.</summary>
public sealed class ModerationTransitionRecordsConfiguration : IEntityTypeConfiguration<ContentDeletionMediaManifest>,
    IEntityTypeConfiguration<ModerationTransitionIntent>
{
    /// <inheritdoc />
    public void Configure(EntityTypeBuilder<ContentDeletionMediaManifest> builder)
    {
        builder.HasKey(m => m.DeletionEventId);
        builder.Property(m => m.DeletionEventId).ValueGeneratedNever();
        builder.Property(m => m.Attachments).HasColumnType("jsonb");
        builder.HasOne<ContentDeletionAuditEvent>().WithOne().HasForeignKey<ContentDeletionMediaManifest>(m => m.DeletionEventId)
            .OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(t => t.HasCheckConstraint("CK_ContentDeletionMediaManifests_Attachments",
            "jsonb_typeof(\"Attachments\") = 'array'"));
    }

    /// <inheritdoc />
    public void Configure(EntityTypeBuilder<ModerationTransitionIntent> builder)
    {
        builder.HasKey(i => i.AuditEventId);
        builder.Property(i => i.AuditEventId).ValueGeneratedNever();
        builder.HasOne<ContentDeletionAuditEvent>().WithOne().HasForeignKey<ModerationTransitionIntent>(i => i.AuditEventId)
            .OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(t => t.HasCheckConstraint("CK_ModerationTransitionIntents_Shape",
            "\"ObservedGeneration\" > 0 AND length(btrim(\"RecipientUserId\")) > 0"));
    }
}

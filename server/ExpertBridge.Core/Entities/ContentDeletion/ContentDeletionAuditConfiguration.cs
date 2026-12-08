// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities.ModerationReports;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.ContentDeletion;

/// <summary>Relational constraints and indexes for audit events and current content deletion state.</summary>
public sealed class ContentDeletionAuditConfiguration : IEntityTypeConfiguration<ContentDeletionAuditEvent>
{
    /// <summary>Maximum persisted length for account and system actor identifiers.</summary>
    public const int ActorIdMaxLength = 256;

    /// <summary>Maximum persisted length for a moderation reason.</summary>
    public const int ReasonMaxLength = 1024;

    /// <inheritdoc />
    public void Configure(EntityTypeBuilder<ContentDeletionAuditEvent> builder)
    {
        builder.HasKey(e => e.Id);
        builder.Property(e => e.Id).ValueGeneratedNever();
        builder.Property(e => e.ActorId).HasMaxLength(ActorIdMaxLength);
        builder.Property(e => e.Reason).HasMaxLength(ReasonMaxLength);
        builder.Property(e => e.LinkedModerationReportId).HasMaxLength(GlobalEntitiesConstraints.MaxIdLength);
        builder.Property(e => e.LinkedModerationReportRevision).HasMaxLength(10);
        builder.HasIndex(e => e.LinkedModerationReportId).HasFilter("\"LinkedModerationReportId\" IS NOT NULL");
        builder.HasOne<ModerationReport>().WithMany().HasForeignKey(e => e.LinkedModerationReportId)
            .HasConstraintName("FK_ContentDeletionAuditEvents_LinkedModerationReport").OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(t => t.HasCheckConstraint("CK_ContentDeletionAuditEvents_ManualReport", $$"""
            CASE WHEN "Reason" IS NOT DISTINCT FROM '{{ContentDeletionAuditEvent.ManualReportDeletionReasonCode}}' THEN
                "Action" = 1 AND "ActorType" IS NOT DISTINCT FROM 3
                AND "LinkedModerationReportId" IS NOT NULL AND length(btrim("LinkedModerationReportId")) > 0
                AND "LinkedModerationReportRevision" IS NOT NULL AND "LinkedModerationReportRevision" ~ '^[0-9]{1,10}$'
            ELSE "LinkedModerationReportId" IS NULL AND "LinkedModerationReportRevision" IS NULL END
            """));
        builder.HasIndex(e => e.OperationId).IsUnique();
        builder.HasIndex(e => new { e.TargetKind, e.TargetId, e.OccurredAt, e.Id });
        builder.HasIndex(e => e.RestoresDeletionEventId).IsUnique()
            .HasFilter("\"RestoresDeletionEventId\" IS NOT NULL");
        builder.HasOne<ContentDeletionAuditEvent>().WithMany().HasForeignKey(e => e.RestoresDeletionEventId)
            .OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(t => t.HasCheckConstraint("CK_ContentDeletionAuditEvents_Shape", """
            "TargetKind" IN (1, 2) AND length(btrim("TargetId")) > 0 AND
            "Id" <> '00000000-0000-0000-0000-000000000000' AND
            "OperationId" <> '00000000-0000-0000-0000-000000000000' AND
            (
                ("Action" = 0 AND "ActorType" IS NULL AND "ActorId" IS NULL AND "Reason" IS NULL
                    AND "RestoresDeletionEventId" IS NULL)
                OR ("Action" = 1 AND "ActorType" IS NOT NULL AND "ActorType" IN (1, 2, 3)
                    AND "ActorId" IS NOT NULL AND length(btrim("ActorId")) > 0 AND "OccurredAt" IS NOT NULL
                    AND "RestoresDeletionEventId" IS NULL)
                OR ("Action" = 2 AND "ActorType" IS NOT NULL AND "ActorType" = 3 AND "ActorId" IS NOT NULL
                    AND length(btrim("ActorId")) > 0 AND "OccurredAt" IS NOT NULL AND "RestoresDeletionEventId" IS NOT NULL)
            )
            """));
    }

    /// <summary>Maps current state without making unknown legacy deletions restorable.</summary>
    public static void ConfigureTarget<T>(EntityTypeBuilder<T> builder, string tableName)
        where T : class, IContentWithDeletionAudit
    {
        builder.Property(c => c.IsDeleted).IsConcurrencyToken();
        builder.Property(c => c.CurrentDeletionEventId).IsConcurrencyToken();
        builder.Property(c => c.ModerationGeneration).HasDefaultValue(1L).ValueGeneratedOnAddOrUpdate();
        builder.Property(c => c.DeletedByActorId).HasMaxLength(ActorIdMaxLength);
        builder.Property(c => c.DeletionReason).HasMaxLength(ReasonMaxLength);
        builder.HasOne<ContentDeletionAuditEvent>().WithMany().HasForeignKey(c => c.CurrentDeletionEventId)
            .OnDelete(DeleteBehavior.Restrict);
        builder.HasIndex(c => new { c.DeletedBy, c.DeletedAt }).HasFilter("\"IsDeleted\"");
        builder.ToTable(t => t.HasCheckConstraint($"CK_{tableName}_DeletionAuditState", """
            ("CurrentDeletionEventId" IS NULL AND "DeletedBy" IS NULL AND "DeletedByActorId" IS NULL
                AND "DeletionReason" IS NULL)
            OR ("IsDeleted" AND "CurrentDeletionEventId" IS NOT NULL AND "DeletedBy" IS NOT NULL
                AND "DeletedBy" IN (1, 2, 3) AND "DeletedByActorId" IS NOT NULL
                AND length(btrim("DeletedByActorId")) > 0 AND "DeletedAt" IS NOT NULL)
            """));
    }
}

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.ContentDeletion;

/// <summary>Recipient-facing notification kinds, not current visibility states.</summary>
public enum ModerationNotificationKind
{
    Removed = (int)ContentDeletionAction.Delete,
    Restored = (int)ContentDeletionAction.Restore
}

/// <summary>Durable materialization and realtime delivery receipt for one committed transition.</summary>
public sealed class ModerationNotificationDelivery
{
    public Guid AuditEventId { get; init; }
    public required string RecipientUserId { get; init; }
    public ModerationNotificationKind Kind { get; init; }

    public Guid? LeaseToken { get; set; }
    public DateTime? RetryAfter { get; set; }
    public DateTime? CompletedAt { get; set; }
}

/// <summary>Keep the logical delivery key even after regular notification retention removes its inbox row.</summary>
public sealed class ModerationNotificationDeliveryConfiguration : IEntityTypeConfiguration<ModerationNotificationDelivery>
{
    public void Configure(EntityTypeBuilder<ModerationNotificationDelivery> builder)
    {
        builder.HasKey(d => new { d.AuditEventId, d.RecipientUserId, d.Kind });
        builder.HasOne<ModerationTransitionIntent>().WithMany().HasForeignKey(d => d.AuditEventId)
            .OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(t => t.HasCheckConstraint("CK_ModerationNotificationDeliveries_Shape", """
            "Kind" IN (1, 2) AND length(btrim("RecipientUserId")) > 0 AND (
                ("CompletedAt" IS NULL AND "LeaseToken" IS NOT NULL AND "RetryAfter" IS NOT NULL) OR
                ("CompletedAt" IS NOT NULL AND "LeaseToken" IS NULL AND "RetryAfter" IS NULL)
            )
            """));
    }
}

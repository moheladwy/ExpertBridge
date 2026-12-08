using ExpertBridge.Core.Entities.ModerationReports;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.ContentDeletion;

/// <summary>One committed AI decision per reviewed revision. A positive row is also the durable clean-work intent.</summary>
public sealed class AiModerationDecisionRecord
{
    public ContentDeletionTargetKind TargetKind { get; init; }
    public required string TargetId { get; init; }
    public long Generation { get; init; }
    public required string ReportId { get; init; }
    public Guid? DeletionEventId { get; init; }
    public bool CleanFollowUpPending { get; init; }
}

public sealed class AiModerationDecisionRecordConfiguration : IEntityTypeConfiguration<AiModerationDecisionRecord>
{
    public void Configure(EntityTypeBuilder<AiModerationDecisionRecord> builder)
    {
        builder.HasKey(d => new { d.TargetKind, d.TargetId, d.Generation });
        builder.HasIndex(d => d.ReportId).IsUnique();
        builder.HasIndex(d => d.DeletionEventId).IsUnique();
        builder.HasOne<ModerationReport>().WithMany().HasForeignKey(d => d.ReportId).OnDelete(DeleteBehavior.Restrict);
        builder.HasOne<ContentDeletionAuditEvent>().WithMany().HasForeignKey(d => d.DeletionEventId)
            .OnDelete(DeleteBehavior.Restrict);
        builder.ToTable(t => t.HasCheckConstraint("CK_AiModerationDecisions_Shape", """
            "TargetKind" IN (1, 2) AND "Generation" > 0 AND
                ("DeletionEventId" IS NULL OR NOT "CleanFollowUpPending")
            """));
    }
}

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.ContentDeletion;

public enum PostEnrichmentKind
{
    Tags = 1,
    Embedding = 2
}

/// <summary>Content-free outbox work with independent retry/acknowledgement per Post generation and effect.</summary>
public sealed class PostEnrichmentWork
{
    public required string PostId { get; init; }
    public long Generation { get; init; }
    public PostEnrichmentKind Kind { get; init; }
    public Guid? RestoreEventId { get; init; }
    public Guid? LeaseToken { get; set; }
    public DateTime? AvailableAt { get; set; }
    public DateTime? CompletedAt { get; set; }
}

public sealed class PostEnrichmentWorkConfiguration : IEntityTypeConfiguration<PostEnrichmentWork>
{
    public void Configure(EntityTypeBuilder<PostEnrichmentWork> builder)
    {
        builder.ToTable("PostEnrichmentWork", t => t.HasCheckConstraint("CK_PostEnrichmentWork_Shape", """
            "Generation" > 0 AND "Kind" IN (1, 2) AND
            (("CompletedAt" IS NULL AND "AvailableAt" IS NOT NULL) OR
             ("CompletedAt" IS NOT NULL AND "AvailableAt" IS NULL AND "LeaseToken" IS NULL))
            """));
        builder.HasKey(w => new { w.PostId, w.Generation, w.Kind });
        builder.Property(w => w.PostId).HasMaxLength(GlobalEntitiesConstraints.MaxIdLength);
        builder.HasIndex(w => new { w.AvailableAt, w.PostId, w.Generation, w.Kind })
            .HasDatabaseName("IX_PostEnrichmentWork_Pending").HasFilter("\"CompletedAt\" IS NULL");
        builder.HasOne<ContentDeletionAuditEvent>().WithMany().HasForeignKey(w => w.RestoreEventId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}

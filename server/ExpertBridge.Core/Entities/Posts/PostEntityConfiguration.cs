using ExpertBridge.Core.EntityConfiguration;
using ExpertBridge.Core.Entities.ContentDeletion;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.Posts;

/// <summary>
///     Configures the Entity Framework Core mapping for the <see cref="Post" /> entity.
/// </summary>
public class PostEntityConfiguration : IEntityTypeConfiguration<Post>
{
    /// <summary>
    ///     Configures the entity mapping, relationships, indexes, and database constraints for posts.
    /// </summary>
    /// <param name="builder">The entity type builder used to configure the entity.</param>
    public void Configure(EntityTypeBuilder<Post> builder)
    {
        builder.HasIndex(x => x.AuthorId);

        // Equality by profile, then stable chronological paging in either direction.
        builder.HasIndex(x => new { x.AuthorId, x.CreatedAt, x.Id }).IsDescending(false, true, false);
        builder.HasIndex(x => new { x.AuthorId, x.UpdatedAt, x.Id }).IsDescending(false, true, false);

        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id)
            .HasMaxLength(GlobalEntitiesConstraints.MaxIdLength)
            .ValueGeneratedOnAdd();

        builder.Property(x => x.Title)
            .IsRequired()
            .HasMaxLength(PostEntityConstraints.MaxTitleLength);

        builder.HasIndex(x => x.Title);
        builder.HasIndex(x => x.IsProcessed);
        builder.HasIndex(x => x.IsTagged);

        builder.Property(x => x.Content)
            .IsRequired()
            .HasMaxLength(PostEntityConstraints.MaxContentLength);

        builder.Property(x => x.CreatedAt)
            .IsRequired()
            .ValueGeneratedOnAdd();

        builder.Property(x => x.LastModified)
            .IsRequired(false)
            .ValueGeneratedOnAddOrUpdate();

        builder.Property(x => x.UpdatedAt)
            .IsRequired(false);

        builder.Property(x => x.IsDeleted)
            .IsRequired();
        ContentDeletionAuditConfiguration.ConfigureTarget(builder, "Posts");

        // Configure one-to-many relationship
        //builder.HasOne(p => p.Author)
        //    .WithMany(p => p.Posts)
        //    .HasForeignKey(p => p.AuthorId)
        //    .IsRequired();

        // Configure one-to-many relationship with PostMedia
        builder.HasMany(p => p.Medias)
            .WithOne(m => m.Post)
            .HasForeignKey(pm => pm.PostId)
            .OnDelete(DeleteBehavior.Cascade)
            .IsRequired(false);

        builder.Property(p => p.Embedding)
            .HasColumnType(ColumnTypes.Vector1024)
            .IsRequired(false);

        builder
            .HasIndex(p => p.Embedding)
            .HasMethod(IndexMethods.Hnsw)
            .HasOperators("vector_cosine_ops")
            .HasStorageParameter("m", 64) // Example, tune this
            .HasStorageParameter("ef_construction", 128) // Example, tune this
            ;
    }
}

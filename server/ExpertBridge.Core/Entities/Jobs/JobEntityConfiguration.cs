// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities.JobReviews;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.Jobs;

/// <summary>
///     Configures the Entity Framework Core mapping for the <see cref="Job" /> entity.
/// </summary>
public class JobEntityConfiguration : IEntityTypeConfiguration<Job>
{
    /// <summary>
    ///     Configures the entity mapping, relationships, and database constraints for jobs.
    /// </summary>
    /// <param name="builder">The entity type builder used to configure the entity.</param>
    public void Configure(EntityTypeBuilder<Job> builder)
    {
        builder.HasKey(x => x.Id);

        builder.Property(x => x.Id)
            .HasMaxLength(GlobalEntitiesConstraints.MaxIdLength)
            .ValueGeneratedOnAdd();

        builder.Property(x => x.Title)
            .IsRequired()
            .HasMaxLength(GlobalEntitiesConstraints.MaxTitleLength);

        builder.Property(x => x.Description)
            .IsRequired()
            .HasMaxLength(GlobalEntitiesConstraints.MaxDescriptionLength);

        builder.Property(x => x.ActualCost)
            .IsRequired()
            .HasPrecision(18, 2);

        builder.Property(x => x.StartedAt)
            .IsRequired(false);

        builder.Property(x => x.EndedAt)
            .IsRequired(false);

        builder.Property(j => j.IsDeleted).IsConcurrencyToken();

        builder.Property(j => j.Status)
            .IsRequired()
            .IsConcurrencyToken()
            .HasConversion<string>()
            .HasMaxLength(GlobalEntitiesConstraints.MaxEnumsLength);

        builder.Property(x => x.CreatedAt)
            .IsRequired();

        builder.Property(x => x.UpdatedAt)
            .IsRequired(false);

        // Author Profile (One-to-Many)
        builder.HasOne(j => j.Author)
            .WithMany(p => p.JobsAsAuthor)
            .HasForeignKey(j => j.AuthorId)
            .IsRequired();


        // Worker Profile (One-to-Many)
        builder.HasOne(j => j.Worker)
            .WithMany(p => p.JobsAsWorker)
            .HasForeignKey(j => j.WorkerId)
            .IsRequired();

        // JobReview (One-to-One)
        builder.HasOne(j => j.Review)
            .WithOne(r => r.Job)
            .HasForeignKey<JobReview>(r => r.JobId)
            .IsRequired(false);

        builder.HasOne(j => j.JobPosting)
            .WithMany(p => p.Jobs)
            .HasForeignKey(j => j.JobPostingId)
            .IsRequired(false);
    }
}

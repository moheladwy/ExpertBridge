// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.JobApplications;

/// <summary>
///     Configures the Entity Framework Core mapping for the <see cref="JobApplication" /> entity.
/// </summary>
public class JobApplicationEntityConfiguration : IEntityTypeConfiguration<JobApplication>
{
    /// <summary>
    ///     Configures the entity mapping, relationships, and database constraints for job applications.
    /// </summary>
    /// <param name="builder">The entity type builder used to configure the entity.</param>
    public void Configure(EntityTypeBuilder<JobApplication> builder)
    {
        builder.ToTable("JobApplications", table => table.HasCheckConstraint(
            "CK_JobApplications_RejectionRequiresNoJob", "\"RejectedAt\" IS NULL OR \"JobId\" IS NULL"));
        builder.HasKey(x => x.Id);
        builder.Property(x => x.Id)
            .HasMaxLength(GlobalEntitiesConstraints.MaxIdLength)
            .ValueGeneratedOnAdd();

        builder.HasIndex(x => x.JobPostingId);

        builder.Property(x => x.CreatedAt)
            .IsRequired()
            .ValueGeneratedOnAdd();

        builder.Property(x => x.CoverLetter)
            .HasMaxLength(GlobalEntitiesConstraints.MaxCoverLetterLength);

        // Profile relationship (One-to-Many)
        builder.HasOne(j => j.Applicant)
            .WithMany(p => p.JobApplications)
            .HasForeignKey(j => j.ApplicantId)
            .IsRequired();

        builder.HasOne(j => j.JobPosting)
            .WithMany(p => p.JobApplications)
            .HasForeignKey(j => j.JobPostingId)
            .IsRequired();

        builder.Property(j => j.JobId)
            .IsConcurrencyToken();

        builder.Property(j => j.RejectedAt).IsConcurrencyToken();
        builder.Property(j => j.IsDeleted).IsConcurrencyToken();

        builder.HasOne(j => j.Job)
            .WithOne()
            .HasForeignKey<JobApplication>(j => j.JobId)
            .OnDelete(DeleteBehavior.Restrict);
    }
}

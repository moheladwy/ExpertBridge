using ExpertBridge.Core.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.Users;

/// <summary>Maps the one-to-one binding separately from legacy account fields.</summary>
public sealed class FirebaseIdentityBindingConfiguration : IEntityTypeConfiguration<FirebaseIdentityBinding>
{
    public void Configure(EntityTypeBuilder<FirebaseIdentityBinding> builder)
    {
        builder.ToTable("FirebaseIdentityBindings", table => table.HasCheckConstraint("CK_FirebaseIdentityBindings_Values",
            "btrim(\"Issuer\") <> '' AND btrim(\"Subject\") <> ''"));
        builder.HasKey(binding => binding.UserId);
        builder.Property(binding => binding.UserId).HasMaxLength(GlobalEntitiesConstraints.MaxIdLength);
        builder.Property(binding => binding.Issuer).HasMaxLength(FirebaseIdentityBinding.MaxIssuerLength)
            .UseCollation("C").IsRequired();
        builder.Property(binding => binding.Subject).HasMaxLength(FirebaseIdentityBinding.MaxSubjectLength)
            .UseCollation("C").IsRequired();
        builder.HasIndex(binding => new { binding.Issuer, binding.Subject }).IsUnique();
        builder.HasOne<User>().WithOne(user => user.FirebaseIdentityBinding)
            .HasForeignKey<FirebaseIdentityBinding>(binding => binding.UserId).OnDelete(DeleteBehavior.Restrict);
    }
}
using System.ComponentModel.DataAnnotations;

namespace ExpertBridge.Contract.Requests.ProfileHistory;

/// <summary>Offset pagination for public profile history. Sort and order names are case-sensitive.</summary>
public sealed class ProfileHistoryRequest : IValidatableObject
{
    /// <summary>Gets or sets the one-based page number.</summary>
    [Range(1, int.MaxValue)]
    public int Page { get; set; } = 1;

    /// <summary>Gets or sets the number of items per page (1–100).</summary>
    [Range(1, 100)]
    public int PageSize { get; set; } = 20;

    /// <summary>Gets or sets the sort key. Popularity means upvotes minus downvotes.</summary>
    [Required]
    [RegularExpression("^(createdAt|updatedAt|popularity)$")]
    public string SortBy { get; set; } = "createdAt";

    /// <summary>Gets or sets the sort direction. Equal sort keys are ordered by ID ascending.</summary>
    [Required]
    [RegularExpression("^(asc|desc)$")]
    public string Order { get; set; } = "desc";

    /// <inheritdoc />
    public IEnumerable<ValidationResult> Validate(ValidationContext validationContext)
    {
        if ((Page - 1L) * PageSize > int.MaxValue)
        {
            yield return new ValidationResult("The requested offset exceeds the supported range.", [nameof(Page)]);
        }
    }
}

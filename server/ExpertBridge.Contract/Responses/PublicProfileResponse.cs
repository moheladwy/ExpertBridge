// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

namespace ExpertBridge.Contract.Responses;

/// <summary>
///     A profile as anyone may see it: anonymous profile reads, suggestions and rankings.
/// </summary>
/// <remarks>
///     Contact and account data (email, phone number, user ID, ban and onboarding state) are deliberately absent.
///     Only the owner's own read (<c>GET /api/profiles</c>) returns them, as <see cref="ProfileResponse" />.
/// </remarks>
public sealed class PublicProfileResponse
{
    /// <summary>Gets or sets the unique identifier of the profile.</summary>
    public required string Id { get; set; }

    /// <summary>Gets or sets the user's first name.</summary>
    public string? FirstName { get; set; }

    /// <summary>Gets or sets the user's last name.</summary>
    public string? LastName { get; set; }

    /// <summary>Gets or sets the user's unique username.</summary>
    public string? Username { get; set; }

    /// <summary>Gets or sets the date and time when the profile was created.</summary>
    public DateTime CreatedAt { get; set; }

    /// <summary>Gets or sets the user's current job title or professional designation.</summary>
    public string? JobTitle { get; set; }

    /// <summary>Gets or sets the user's professional biography.</summary>
    public string? Bio { get; set; }

    /// <summary>Gets or sets the URL of the user's profile picture.</summary>
    public string? ProfilePictureUrl { get; set; }

    /// <summary>Gets or sets the average rating of the user's work and expertise.</summary>
    public double Rating { get; set; }

    /// <summary>Gets or sets the total number of ratings received.</summary>
    public int RatingCount { get; set; }

    /// <summary>Gets or sets the total nondeleted posts in this profile's history.</summary>
    public int PostCount { get; set; }

    /// <summary>Gets or sets the total nondeleted top-level comments in this profile's history.</summary>
    public int CommentCount { get; set; }

    /// <summary>Gets or sets total upvotes on nondeleted posts.</summary>
    public int PostsUpvotes { get; set; }

    /// <summary>Gets or sets total downvotes on nondeleted posts.</summary>
    public int PostsDownvotes { get; set; }

    /// <summary>Gets or sets the total number of upvotes received on the user's comments.</summary>
    public int CommentsUpvotes { get; set; }

    /// <summary>Gets or sets the total number of downvotes received on the user's comments.</summary>
    public int CommentsDownvotes { get; set; }

    /// <summary>Gets or sets the user's reputation score calculated from engagement metrics.</summary>
    public int Reputation { get; set; }

    /// <summary>Gets or sets the list of skill names associated with the profile.</summary>
    public List<string>? Skills { get; set; } = [];

    /// <summary>Copies the public fields of a full profile, leaving contact and account data behind.</summary>
    /// <param name="profile">The full profile.</param>
    /// <returns>The public view of <paramref name="profile" />.</returns>
    public static PublicProfileResponse From(ProfileResponse profile)
    {
        ArgumentNullException.ThrowIfNull(profile);
        return new PublicProfileResponse
        {
            Id = profile.Id,
            FirstName = profile.FirstName,
            LastName = profile.LastName,
            Username = profile.Username,
            CreatedAt = profile.CreatedAt,
            JobTitle = profile.JobTitle,
            Bio = profile.Bio,
            ProfilePictureUrl = profile.ProfilePictureUrl,
            Rating = profile.Rating,
            RatingCount = profile.RatingCount,
            PostCount = profile.PostCount,
            CommentCount = profile.CommentCount,
            PostsUpvotes = profile.PostsUpvotes,
            PostsDownvotes = profile.PostsDownvotes,
            CommentsUpvotes = profile.CommentsUpvotes,
            CommentsDownvotes = profile.CommentsDownvotes,
            Reputation = profile.Reputation,
            Skills = profile.Skills
        };
    }
}

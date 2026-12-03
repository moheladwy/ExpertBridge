namespace ExpertBridge.Contract.Responses;

/// <summary>A flat profile-history comment, with the title of its visible associated post when available.</summary>
public sealed record ProfileCommentResponse : CommentResponse
{
    /// <summary>Gets or sets the post title, or null for a deleted/unavailable post or a job comment.</summary>
    public string? PostTitle { get; set; }
}

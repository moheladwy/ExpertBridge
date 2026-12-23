namespace ExpertBridge.Contract.Requests.MediaObject;

/// <summary>
///     The one media upload policy shared by presigning (<c>POST /api/media/generate-urls</c>), the presigner and the
///     attach validators (#477): a single size limit and the content types a post, job posting or comment can attach.
/// </summary>
public static class MediaUploadPolicy
{
    /// <summary>
    ///     The largest upload in bytes (150 MiB). The presign validator and <c>S3Service</c> enforce it, and it is
    ///     the value signed as <c>x-amz-meta-max-size</c>.
    /// </summary>
    public const long MaxFileSizeBytes = 150L * 1024 * 1024;

    /// <summary>The content types that can be attached, in canonical form.</summary>
    public static readonly IReadOnlyList<string> AttachableContentTypes =
    [
        "image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4", "video/webm", "application/pdf"
    ];

    /// <summary>The validation message for a content type that can't be uploaded and attached.</summary>
    public static readonly string UnsupportedTypeMessage =
        $"Media type must be one of: {string.Join(", ", AttachableContentTypes)}";

    private static readonly HashSet<string> Attachable = new(AttachableContentTypes, StringComparer.Ordinal);

    /// <summary>
    ///     The canonical form of a content type: trimmed, lowercased, and with <c>image/jpg</c> mapped to
    ///     <c>image/jpeg</c>.
    /// </summary>
    public static string Normalize(string? contentType)
    {
        var type = (contentType ?? string.Empty).Trim().ToLowerInvariant();
        return type == "image/jpg" ? "image/jpeg" : type;
    }

    /// <summary>Whether a content type (in any accepted spelling, including <c>image/jpg</c>) can be uploaded.</summary>
    public static bool IsAttachable(string? contentType) => Attachable.Contains(Normalize(contentType));

    /// <summary>
    ///     Whether a stored attachment type is canonical. Attach requests store the type as sent, so they must use the
    ///     canonical spelling (case-insensitive, as before): no alias and no surrounding whitespace.
    /// </summary>
    public static bool IsCanonicalAttachable(string? contentType) =>
        contentType != null && Attachable.Contains(contentType.ToLowerInvariant());
}

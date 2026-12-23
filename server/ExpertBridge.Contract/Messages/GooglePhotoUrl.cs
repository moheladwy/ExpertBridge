namespace ExpertBridge.Contract.Messages;

/// <summary>
///     The one rule for which profile photos the worker copies from Google: an absolute https URL whose host is
///     <c>googleusercontent.com</c> or a subdomain of it. The API decides when to queue the move with it, and the worker
///     checks the URL it is about to download with it.
/// </summary>
public static class GooglePhotoUrl
{
    /// <summary>The named HTTP client the worker downloads Google photos with (automatic redirects disabled).</summary>
    public const string HttpClientName = "GooglePhotos";

    /// <summary>Whether <paramref name="url" /> is an https URL on Google's photo host.</summary>
    public static bool IsGooglePhoto(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
        uri.Scheme == Uri.UriSchemeHttps &&
        string.IsNullOrEmpty(uri.UserInfo) &&
        (uri.Host.Equals("googleusercontent.com", StringComparison.OrdinalIgnoreCase) ||
            uri.Host.EndsWith(".googleusercontent.com", StringComparison.OrdinalIgnoreCase));
}

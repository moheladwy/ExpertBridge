using System.Security.Claims;

namespace ExpertBridge.Application.Helpers;

/// <summary>
///     A bearer identity carrying the raw issuer and subject from the token validated by the Firebase handler.
///     It is an in-process identity type, not a claim that could be supplied in a token or request body.
/// </summary>
public sealed class VerifiedFirebaseIdentity(ClaimsIdentity bearerIdentity, string issuer, string subject,
    string? email, bool isEmailVerified) : ClaimsIdentity(bearerIdentity)
{
    public string FirebaseIssuer { get; } = issuer;
    public string FirebaseSubject { get; } = subject;
    public string? FirebaseEmail { get; } = email;
    public bool IsEmailVerified { get; } = isEmailVerified;

    public static VerifiedFirebaseIdentity? FromPrincipal(ClaimsPrincipal? principal) =>
        principal?.Identities.OfType<VerifiedFirebaseIdentity>().SingleOrDefault(identity => identity.IsAuthenticated);

    public override ClaimsIdentity Clone() =>
        new VerifiedFirebaseIdentity(this, FirebaseIssuer, FirebaseSubject, FirebaseEmail, IsEmailVerified);
}
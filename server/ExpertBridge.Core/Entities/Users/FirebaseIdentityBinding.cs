namespace ExpertBridge.Core.Entities.Users;

/// <summary>One verified Firebase identity associated with one stable application user ID.</summary>
public sealed class FirebaseIdentityBinding
{
    public const int MaxIssuerLength = 256;
    public const int MaxSubjectLength = 128;

    public string UserId { get; private set; } = null!;
    public string Issuer { get; private set; } = null!;
    public string Subject { get; private set; } = null!;

    private FirebaseIdentityBinding() { }

    public FirebaseIdentityBinding(string issuer, string subject)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(issuer);
        ArgumentException.ThrowIfNullOrWhiteSpace(subject);
        Issuer = issuer;
        Subject = subject;
    }
}
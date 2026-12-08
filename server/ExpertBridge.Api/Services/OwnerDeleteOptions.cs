namespace ExpertBridge.Api.Services;

/// <summary>Rollout settings for the public owner DELETE routes.</summary>
public sealed class OwnerDeleteOptions
{
    /// <summary>The configuration section bound to these options.</summary>
    public const string Section = "OwnerDelete";

    /// <summary>
    ///     Temporary cutover switch. When true, a caller whose validated Firebase identity has no binding may still act
    ///     as the single active, unbound account whose email equals the token's verified <c>email</c> claim
    ///     (case-insensitive). Bound identities never use it. Set to false once unbound active users reach zero.
    /// </summary>
    public bool AllowVerifiedEmailFallback { get; set; } = true;
}

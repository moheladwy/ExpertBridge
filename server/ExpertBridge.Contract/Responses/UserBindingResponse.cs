// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

namespace ExpertBridge.Contract.Responses;

/// <summary>
///     The result of provisioning or syncing the application account for the caller's Firebase identity
///     (<c>PUT /api/users</c>), or of reading it back (<c>GET /api/users/binding</c>).
/// </summary>
public sealed class UserBindingResponse
{
    /// <summary>The account was created by this request.</summary>
    public const string Created = "created";

    /// <summary>An existing account was changed by this request.</summary>
    public const string Updated = "updated";

    /// <summary>The account already matched the request (or the request was a read); nothing was written.</summary>
    public const string Unchanged = "unchanged";

    /// <summary>Gets or sets what the request did: <c>created</c>, <c>updated</c> or <c>unchanged</c>.</summary>
    public required string Outcome { get; set; }

    /// <summary>Gets or sets the application user ID.</summary>
    public required string UserId { get; set; }

    /// <summary>Gets or sets the user's profile ID.</summary>
    public required string ProfileId { get; set; }

    /// <summary>Gets or sets the account email.</summary>
    public required string Email { get; set; }

    /// <summary>Gets or sets a value indicating whether the identity's email is verified.</summary>
    public bool IsEmailVerified { get; set; }

    /// <summary>Gets or sets a value indicating whether the user has completed onboarding.</summary>
    public bool IsOnboarded { get; set; }
}

/// <summary>
///     Problem <c>code</c> values for a refused <c>PUT /api/users</c>. Every refusal is a <c>409 Conflict</c> problem
///     carrying one of these codes.
/// </summary>
public static class UserBindingProblemCodes
{
    /// <summary>The email belongs to an account bound to a different sign-in identity.</summary>
    public const string EmailBoundToOtherIdentity = "email_bound_to_other_identity";

    /// <summary>Several accounts (for example case variants) match the email, so none can be chosen safely.</summary>
    public const string EmailAmbiguous = "email_ambiguous";

    /// <summary>The account for this email has been deleted.</summary>
    public const string AccountDeleted = "account_deleted";

    /// <summary>An existing, unbound account matches the email, and the identity's email is not verified yet.</summary>
    public const string EmailNotVerified = "email_not_verified";

    /// <summary>The account exists but its profile has been deleted.</summary>
    public const string ProfileDeleted = "profile_deleted";
}

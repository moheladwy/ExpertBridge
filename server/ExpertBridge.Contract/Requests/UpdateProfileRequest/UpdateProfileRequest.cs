// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

namespace ExpertBridge.Contract.Requests.UpdateProfileRequest;

/// <summary>
///     Represents a request to update user profile information.
/// </summary>
/// <remarks>
///     All properties are optional. A property that is omitted or <see langword="null" /> keeps its stored value.
///     An empty or whitespace string clears <see cref="JobTitle" />, <see cref="Bio" /> and <see cref="PhoneNumber" />;
///     <see cref="FirstName" />, <see cref="LastName" /> and <see cref="Username" /> can't be cleared (400).
///     <see cref="Skills" /> is replaced entirely when provided; an empty list removes all skills.
/// </remarks>
public sealed class UpdateProfileRequest
{
    /// <summary>
    ///     Gets or sets the user's job title or professional designation.
    /// </summary>
    public string? JobTitle { get; set; }

    /// <summary>
    ///     Gets or sets the user's professional biography.
    /// </summary>
    public string? Bio { get; set; }

    /// <summary>
    ///     Gets or sets the user's first name.
    /// </summary>
    public string? FirstName { get; set; }

    /// <summary>
    ///     Gets or sets the user's last name.
    /// </summary>
    public string? LastName { get; set; }

    /// <summary>
    ///     Gets or sets the user's username.
    /// </summary>
    /// <remarks>
    ///     Usernames must be unique across the platform.
    /// </remarks>
    public string? Username { get; set; }

    /// <summary>
    ///     Gets or sets the user's phone number.
    /// </summary>
    public string? PhoneNumber { get; set; }

    /// <summary>
    ///     Gets or sets the full list of skill names. Omitted or <see langword="null" /> keeps the stored skills; an empty
    ///     list removes them all; a list replaces them. Names are stored trimmed and lowercased, at most 256 characters.
    /// </summary>
    public List<string>? Skills { get; set; }
}

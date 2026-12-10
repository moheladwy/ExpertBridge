// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

namespace ExpertBridge.Contract.Messages;

/// <summary>An item in a broker notification batch. The worker persists an inbox row before attempting realtime delivery.</summary>
public sealed class SendNotificationMessage
{
    /// <summary>
    ///     Gets or sets the profile ID of the recipient user who should receive this notification.
    /// </summary>
    public string RecipientId { get; set; }

    /// <summary>
    ///     Gets or sets the profile ID of the sender user who triggered this notification.
    /// </summary>
    public string SenderId { get; set; }

    /// <summary>
    ///     Gets or sets the human-readable notification message text.
    /// </summary>
    public string Message { get; set; }

    /// <summary>
    ///     Gets or sets a value indicating whether the notification should be marked as read initially.
    /// </summary>
    /// <remarks>
    ///     Typically false for new notifications. May be true for system-generated notifications.
    /// </remarks>
    public bool IsRead { get; set; }

    /// <summary>
    ///     Gets or sets the optional URL for navigation when the user clicks the notification.
    /// </summary>
    /// <remarks>
    ///     Examples: /posts/{id}, /comments/{id}, /jobs/{id}/applications, etc.
    /// </remarks>
    public string? ActionUrl { get; set; }

    /// <summary>
    ///     Gets or sets the optional URL for an icon or avatar displayed with the notification.
    /// </summary>
    /// <remarks>
    ///     Typically the sender's profile picture or related content thumbnail.
    /// </remarks>
    public string? IconUrl { get; set; }

    /// <summary>
    ///     Gets or sets the optional URL for navigation when the user clicks the notification icon.
    /// </summary>
    /// <remarks>
    ///     Typically links to the sender's profile page: /profiles/{senderId}
    /// </remarks>
    public string? IconActionUrl { get; set; }
}

// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

namespace ExpertBridge.Contract.Messages;

/// <summary>An ordered batch of notification items published through MassTransit. An empty batch is a valid no-op.</summary>
public sealed class SendNotificationsRequestMessage
{
    /// <summary>
    ///     Gets or sets the list of notifications to be processed in this batch request.
    /// </summary>
    /// <remarks>
    ///     Initialized to an empty list to prevent null reference exceptions.
    ///     Typically contains 1-10 notifications per batch under normal load.
    /// </remarks>
    public List<SendNotificationMessage> Notifications { get; set; } = new();
}

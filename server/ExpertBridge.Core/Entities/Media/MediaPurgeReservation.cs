// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.ComponentModel.DataAnnotations;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Core.Entities.Media;

/// <summary>One non-reusable object key in the configured media namespace.</summary>
[PrimaryKey(nameof(Key))]
[Index(nameof(Bucket), nameof(ConfirmedAt))]
public sealed class MediaPurgeReservation
{
    /// <summary>The exact S3 key. A confirmed purge leaves a permanent tombstone to prevent late deletes of reused keys.</summary>
    public required string Key { get; set; }

    /// <summary>Bucket captured before dispatch; an unrelated bucket must not consume this reservation.</summary>
    [MaxLength(255)]
    public required string Bucket { get; set; }

    /// <summary>When purge was reserved, before any remote request.</summary>
    public DateTime ReservedAt { get; set; }

    /// <summary>Null until a delete explicitly confirms this key and database finalization succeeds.</summary>
    public DateTime? ConfirmedAt { get; set; }
}

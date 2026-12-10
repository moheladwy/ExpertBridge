// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ExpertBridge.Core.Entities.Notifications;

/// <summary>Identifies one delivered broker item independently of inbox retention.</summary>
public sealed class NotificationDeliveryReceipt
{
    public Guid BrokerMessageId { get; set; }
    public int ItemOrdinal { get; set; }
}

/// <summary>Maps the append-only receipt key without any reference to the inbox row.</summary>
public sealed class NotificationDeliveryReceiptConfiguration : IEntityTypeConfiguration<NotificationDeliveryReceipt>
{
    /// <inheritdoc />
    public void Configure(EntityTypeBuilder<NotificationDeliveryReceipt> builder)
    {
        builder.ToTable("NotificationDeliveryReceipts", "public");
        builder.HasKey(receipt => new { receipt.BrokerMessageId, receipt.ItemOrdinal });
    }
}

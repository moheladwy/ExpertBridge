// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Notifications;
using ExpertBridge.Worker.Consumers;
using ExpertBridge.Worker.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;
using static ExpertBridge.Tests.Integration.NotificationConsumerTestSupport;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class NotificationPreviewPersistenceTests(PostgresFixture database)
{
    [Fact]
    public async Task LegacyOverlongEnvelope_PersistsWellFormedBoundedPreviewWithoutChangingSource()
    {
        var recipient = Guid.NewGuid().ToString("N");
        var fitting = "old�" + new string('x', Notification.MaxMessageLength - 6);
        var source = "old\0" + new string('x', Notification.MaxMessageLength - 6) + "👩‍💻 and more";
        var item = Item(recipient, source);
        var hub = new RecordingHub();
        var consumer = new NotificationSendingPipelineConsumer(NullLogger<NotificationSendingPipelineConsumer>.Instance,
            new NotificationDeliveryStore(new ContextFactory(() => database.CreateContext())),
            new RecipientRealtimePublisher(hub));

        await consumer.Consume(Envelope(Guid.NewGuid(), [item]));

        await using var read = database.CreateContext();
        var row = await read.Notifications.SingleOrDefaultAsync(n => n.RecipientId == recipient);
        row.ShouldNotBeNull();
        row.Message.ShouldBe(fitting + "…");
        row.ActionUrl.ShouldBe(item.ActionUrl);
        item.Message.ShouldBe(source);
        Assert.Single(hub.Attempts).Notice.Id.ShouldBe(row.Id);
    }

    [Fact]
    public async Task LegacyEnvelopeWithValidProfileIcon_DropsOnlyOversizedNotificationIcon()
    {
        var id = Guid.NewGuid().ToString("N");
        const string origin = "https://example.test/";
        var icon = origin + new string('x', 2048 - origin.Length);
        await using var db = database.CreateContext();
        var user = new User
        {
            Id = id, ProviderId = id, Email = $"{id}@example.test", Username = id, FirstName = "Test", LastName = "User",
            Profile = new Profile
            {
                Id = id, Email = $"{id}@example.test", Username = id, FirstName = "Test", LastName = "User",
                ProfilePictureUrl = icon
            }
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        var item = Item(id);
        item.IconUrl = user.Profile.ProfilePictureUrl;
        var hub = new RecordingHub();
        var consumer = new NotificationSendingPipelineConsumer(NullLogger<NotificationSendingPipelineConsumer>.Instance,
            new NotificationDeliveryStore(new ContextFactory(() => database.CreateContext())),
            new RecipientRealtimePublisher(hub));

        await consumer.Consume(Envelope(Guid.NewGuid(), [item]));

        await using var read = database.CreateContext();
        var row = await read.Notifications.SingleOrDefaultAsync(n => n.RecipientId == id);
        row.ShouldNotBeNull();
        row.IconUrl.ShouldBeNull();
        row.IconActionUrl.ShouldBe(item.IconActionUrl);
        item.IconUrl.ShouldBe(icon);
        (await read.Profiles.SingleAsync(p => p.Id == id)).ProfilePictureUrl.ShouldBe(icon);
    }
}

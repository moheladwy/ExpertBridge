using System.Security.Claims;
using ExpertBridge.Api.Controllers;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Core.Entities.Notifications;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

[Collection(PostgresTestGroup.Name)]
public sealed class NotificationReadTests(PostgresFixture database)
{
    [Fact]
    public async Task MarkRead_OwnedUnreadNotificationPersistsReadAndRepeatedReadReturnsNoContent()
    {
        var fixture = await SeedAsync(database);
        await using var db = database.CreateContext();
        var controller = CreateController(db, fixture.OwnerEmail);

        var first = await controller.MarkRead(fixture.NotificationId);
        var repeated = await controller.MarkRead(fixture.NotificationId);

        first.ShouldBeOfType<NoContentResult>().StatusCode.ShouldBe(StatusCodes.Status204NoContent);
        repeated.ShouldBeOfType<NoContentResult>().StatusCode.ShouldBe(StatusCodes.Status204NoContent);
        (await db.Notifications.Where(n => n.Id == fixture.NotificationId).Select(n => n.IsRead).SingleAsync())
            .ShouldBeTrue();
    }

    [Fact]
    public async Task MarkRead_ForeignAndMissingNotificationsReturnNotFoundWithoutChangingForeignNotification()
    {
        var fixture = await SeedAsync(database);
        await using var db = database.CreateContext();
        var controller = CreateController(db, fixture.OtherEmail);

        var foreign = await controller.MarkRead(fixture.NotificationId);
        var missing = await controller.MarkRead($"{fixture.Prefix}-missing");

        foreign.ShouldBeOfType<NotFoundResult>().StatusCode.ShouldBe(StatusCodes.Status404NotFound);
        missing.ShouldBeOfType<NotFoundResult>().StatusCode.ShouldBe(StatusCodes.Status404NotFound);
        (await db.Notifications.Where(n => n.Id == fixture.NotificationId).Select(n => n.IsRead).SingleAsync())
            .ShouldBeFalse();
    }

    private static NotificationsController CreateController(ExpertBridge.Data.DatabaseContexts.ExpertBridgeDbContext db, string email)
    {
        var http = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.Email, email)], "integration"))
        };
        var auth = new AuthorizationHelper(db, new HttpContextAccessor { HttpContext = http });
        return new NotificationsController(auth, new NotificationsService(db));
    }

    private static async Task<Fixture> SeedAsync(PostgresFixture database)
    {
        var prefix = Guid.NewGuid().ToString("N");
        var ownerEmail = $"{prefix}-owner@test.invalid";
        var otherEmail = $"{prefix}-other@test.invalid";
        await using var db = database.CreateContext();

        AddUser(db, prefix, "owner", ownerEmail);
        AddUser(db, prefix, "other", otherEmail);
        db.Notifications.Add(new Notification
        {
            Id = $"{prefix}-notification",
            RecipientId = $"{prefix}-owner-profile",
            Message = "Synthetic integration notification"
        });
        await db.SaveChangesAsync();

        return new Fixture(prefix, ownerEmail, otherEmail, $"{prefix}-notification");
    }

    private static void AddUser(ExpertBridge.Data.DatabaseContexts.ExpertBridgeDbContext db, string prefix, string name, string email)
    {
        db.Users.Add(new User
        {
            Id = $"{prefix}-{name}-user",
            ProviderId = $"{prefix}-{name}-provider",
            Email = email,
            Username = $"{prefix}-{name}",
            FirstName = name,
            LastName = "Fixture",
            Profile = new Profile
            {
                Id = $"{prefix}-{name}-profile",
                Email = email,
                Username = $"{prefix}-{name}-profile",
                FirstName = name,
                LastName = "Fixture"
            }
        });
    }

    private sealed record Fixture(string Prefix, string OwnerEmail, string OtherEmail, string NotificationId);
}

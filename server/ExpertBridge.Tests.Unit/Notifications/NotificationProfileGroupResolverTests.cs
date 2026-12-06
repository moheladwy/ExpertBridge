// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Security.Claims;
using ExpertBridge.Api.Services;

namespace ExpertBridge.Tests.Unit.Notifications;

public sealed class NotificationProfileGroupResolverTests
{
    [Fact]
    public async Task GetProfileIdAsync_MapsAuthenticatedEmailToDatabaseProfileId()
    {
        using var context = InMemoryDbContextFixture.Create();
        const string userId = "database-user-id";
        const string email = "recipient@example.test";
        var profile = new Profile
        {
            Id = "profile-id",
            UserId = userId,
            Email = email,
            Username = "recipient",
            FirstName = "Test",
            LastName = "Recipient"
        };
        context.Users.Add(new User
        {
            Id = userId,
            ProviderId = "firebase-provider-id",
            Email = email,
            Username = "recipient",
            FirstName = "Test",
            LastName = "Recipient",
            Profile = profile
        });
        await context.SaveChangesAsync();

        var principal = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.Email, email)], "test"));
        var resolver = new NotificationProfileGroupResolver(context);

        var profileId = await resolver.GetProfileIdAsync(principal, CancellationToken.None);

        profileId.ShouldBe("profile-id");
    }

    [Fact]
    public async Task GetProfileIdAsync_ReturnsNullWhenPrincipalHasNoEmailClaim()
    {
        using var context = InMemoryDbContextFixture.Create();
        var principal = new ClaimsPrincipal(new ClaimsIdentity());
        var resolver = new NotificationProfileGroupResolver(context);

        var profileId = await resolver.GetProfileIdAsync(principal, CancellationToken.None);

        profileId.ShouldBeNull();
    }
}

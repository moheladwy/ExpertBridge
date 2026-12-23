using System.Reflection;
using System.Security.Claims;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Contract.Messages;
using ExpertBridge.Contract.Requests.UpdateUserRequest;
using MassTransit;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     A Google profile photo is queued for the move to S3 when an account gets it (#474), instead of waiting for the
///     10-hour sweep; nothing is queued when there is no Google photo.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class GooglePhotoMoveTests(PostgresFixture database)
{
    private const string GooglePhoto = "https://lh3.googleusercontent.com/a/photo=s96-c";

    [Fact]
    public async Task NewUserWithAGooglePhoto_QueuesExactlyOneMove()
    {
        var (subject, email) = NewAccount();

        var published = await SyncAsync(subject, email, GooglePhoto);

        var message = published.ShouldHaveSingleItem().ShouldBeOfType<MoveProfileImageFromGoogleToS3Message>();
        message.ProfileId.ShouldBe(await ProfileIdAsync(email));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("https://cdn.example.test/avatar.png")]
    [InlineData("https://googleusercontent.com.evil.test/a.png")]
    public async Task NewUserWithoutAGooglePhoto_QueuesNothing(string? photo)
    {
        var (subject, email) = NewAccount();

        (await SyncAsync(subject, email, photo)).ShouldBeEmpty();
    }

    [Fact]
    public async Task FillingAnEmptyPictureWithAGooglePhoto_QueuesTheMove_AndAKeptPictureDoesNot()
    {
        var (subject, email) = NewAccount();
        (await SyncAsync(subject, email, null)).ShouldBeEmpty();

        var filled = await SyncAsync(subject, email, GooglePhoto);
        filled.ShouldHaveSingleItem().ShouldBeOfType<MoveProfileImageFromGoogleToS3Message>()
            .ProfileId.ShouldBe(await ProfileIdAsync(email));

        // The stored picture is kept on later syncs, so there is nothing new to move.
        (await SyncAsync(subject, email, "https://lh3.googleusercontent.com/a/other")).ShouldBeEmpty();
    }

    private async Task<List<object?>> SyncAsync(string subject, string email, string? photo)
    {
        await using var db = database.CreateContext();
        var identity = new VerifiedFirebaseIdentity(new ClaimsIdentity([], "Bearer"), OwnerDeleteApi.Issuer, subject,
            email, true);
        var accessor = new HttpContextAccessor
        {
            HttpContext = new DefaultHttpContext { User = new ClaimsPrincipal(identity) }
        };
        var publisher = DispatchProxy.Create<IPublishEndpoint, JobLifecycleTestProbes.RecordingPublishEndpoint>();
        var service = new UserService(new AuthorizationHelper(db, accessor), db, publisher,
            new UpdateUserRequestValidator());

        var result = await service.UpdateUserAsync(new UpdateUserRequest
        {
            Email = email, ProviderId = subject, IsEmailVerified = true, FirstName = "Photo", LastName = "Owner",
            ProfilePictureUrl = photo
        }, identity, CancellationToken.None);

        result.Refusal.ShouldBeNull();
        return [.. ((JobLifecycleTestProbes.RecordingPublishEndpoint)(object)publisher).Published];
    }

    private async Task<string> ProfileIdAsync(string email)
    {
        await using var db = database.CreateContext();
        return await db.Profiles.Where(p => p.Email == email).Select(p => p.Id).SingleAsync();
    }

    private static (string Subject, string Email) NewAccount()
    {
        var subject = Guid.NewGuid().ToString("N");
        return (subject, $"{subject}@photo.test");
    }
}

using System.Net;
using System.Security.Claims;
using System.Text.Json;
using ExpertBridge.Api.Services;
using ExpertBridge.Application.Helpers;
using ExpertBridge.Core.Exceptions;
using Microsoft.AspNetCore.Http;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     A valid session that is not (yet) bound to an account is an account state, not an authentication failure
///     (#476): every member endpoint reports it with the same documented 409 and problem <c>code</c>, and 401 stays
///     reserved for a missing, invalid or expired token.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class AccountStateStatusTests(PostgresFixture database)
{
    private const string NotProvisioned = "profile_not_provisioned";

    [Theory]
    [InlineData("GET", "/api/profiles")]
    [InlineData("GET", "/api/notifications")]
    [InlineData("PATCH", "/api/notifications")]
    [InlineData("PATCH", "/api/notifications/any-id/read")]
    public async Task UnprovisionedSession_GetsACoded409WithRetryAfter(string method, string path)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var subject = Guid.NewGuid().ToString("N");
        var token = api.Token(subject, $"{subject}@unprovisioned.test");

        using var response = await api.SendAsync(new HttpMethod(method), path, token);

        var body = await response.Content.ReadAsStringAsync();
        response.StatusCode.ShouldBe(HttpStatusCode.Conflict, body);
        using var json = JsonDocument.Parse(body);
        json.RootElement.GetProperty("code").GetString().ShouldBe(NotProvisioned);
        json.RootElement.GetProperty("status").GetInt32().ShouldBe(409);
        response.Headers.RetryAfter.ShouldNotBeNull();
    }

    [Theory]
    [InlineData("/api/profiles")]
    [InlineData("/api/notifications")]
    public async Task MissingToken_IsABare401(string path)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);

        using var response = await api.SendAsync(HttpMethod.Get, path);

        response.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        (await response.Content.ReadAsStringAsync()).ShouldNotContain(NotProvisioned);
    }

    [Fact]
    public async Task ProvisionedSession_ReadsItsProfile()
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var subject = Guid.NewGuid().ToString("N");
        var email = $"{subject}@provisioned.test";
        var token = api.Token(subject, email);
        using (var put = await api.PutUserAsync(token, email, subject))
            put.IsSuccessStatusCode.ShouldBeTrue(await put.Content.ReadAsStringAsync());

        using var response = await api.SendAsync(HttpMethod.Get, "/api/profiles", token);

        response.StatusCode.ShouldBe(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task GetCurrentUserProfileOrThrow_DistinguishesAnUnboundSessionFromNoSession()
    {
        await using var db = database.CreateContext();
        var unbound = new DefaultHttpContext
        {
            User = new ClaimsPrincipal(new VerifiedFirebaseIdentity(new ClaimsIdentity([], "Bearer"),
                OwnerDeleteApi.Issuer, Guid.NewGuid().ToString("N"), "nobody@unbound.test", true))
        };
        var anonymous = new DefaultHttpContext();

        await Should.ThrowAsync<ProfileNotProvisionedException>(() => Service(unbound).GetCurrentUserProfileOrThrowAsync());
        var noSession = await Should.ThrowAsync<UnauthorizedException>(() =>
            Service(anonymous).GetCurrentUserProfileOrThrowAsync());
        noSession.ShouldNotBeOfType<ProfileNotProvisionedException>();

        UserService Service(HttpContext context) =>
            new(new AuthorizationHelper(db, new HttpContextAccessor { HttpContext = context }), db, null!, null!);
    }
}

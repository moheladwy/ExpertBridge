using System.Net;
using System.Text.Json;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>
///     The contract of <c>PUT /api/users</c> and <c>GET /api/users/binding</c> (#475): a DTO with an outcome on success,
///     a problem with a stable <c>code</c> for every refusal, an idempotent repeat, and a read-only status check.
/// </summary>
[Collection(PostgresTestGroup.Name)]
public sealed class UserBindingContractTests(PostgresFixture database)
{
    [Fact]
    public async Task Put_ReturnsABindingDtoWithAnOutcome_AndARepeatIsUnchangedWithoutWriting()
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var (subject, email) = NewAccount();
        var token = api.Token(subject, email);

        var created = await ReadAsync(await api.PutUserAsync(token, email, subject), HttpStatusCode.OK);
        created.GetProperty("outcome").GetString().ShouldBe("created");
        created.GetProperty("email").GetString().ShouldBe(email);
        created.GetProperty("isEmailVerified").GetBoolean().ShouldBeTrue();
        created.GetProperty("isOnboarded").GetBoolean().ShouldBeFalse();
        var userId = created.GetProperty("userId").GetString();
        var profileId = created.GetProperty("profileId").GetString();
        userId.ShouldNotBeNullOrWhiteSpace();
        profileId.ShouldNotBeNullOrWhiteSpace();
        // The EF entity is not the contract: no navigation or internal fields leak.
        foreach (var leaked in new[] { "profile", "providerId", "firebaseIdentityBinding", "isDeleted", "username" })
            created.TryGetProperty(leaked, out _).ShouldBeFalse(leaked);

        var before = await LastModifiedAsync(userId!);
        var repeat = await ReadAsync(await api.PutUserAsync(token, email, subject), HttpStatusCode.OK);
        repeat.GetProperty("outcome").GetString().ShouldBe("unchanged");
        repeat.GetProperty("userId").GetString().ShouldBe(userId);
        repeat.GetProperty("profileId").GetString().ShouldBe(profileId);
        (await LastModifiedAsync(userId!)).ShouldBe(before);

        using var rename = await api.SendAsync(HttpMethod.Put, "/api/users", token, System.Net.Http.Json.JsonContent.Create(
            new { email, providerId = subject, isEmailVerified = true, firstName = "Renamed", lastName = "Owner" }));
        (await ReadAsync(rename, HttpStatusCode.OK)).GetProperty("outcome").GetString().ShouldBe("updated");
    }

    [Fact]
    public async Task BindingStatus_ConfirmsTheBindingReadOnly_EvenBeforeEmailVerification()
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var (subject, email) = NewAccount();
        var unverified = api.Token(subject, email, emailVerified: false);

        using (var missing = await api.SendAsync(HttpMethod.Get, "/api/users/binding", unverified))
        {
            var problem = await ReadAsync(missing, HttpStatusCode.Conflict);
            problem.GetProperty("code").GetString().ShouldBe("profile_not_provisioned");
        }

        var created = await ReadAsync(await api.PutUserAsync(unverified, email, subject, emailVerified: false),
            HttpStatusCode.OK);
        var before = await LastModifiedAsync(created.GetProperty("userId").GetString()!);

        var status = await ReadAsync(await api.SendAsync(HttpMethod.Get, "/api/users/binding", unverified),
            HttpStatusCode.OK);
        status.GetProperty("outcome").GetString().ShouldBe("unchanged");
        status.GetProperty("userId").GetString().ShouldBe(created.GetProperty("userId").GetString());
        status.GetProperty("isEmailVerified").GetBoolean().ShouldBeFalse();
        (await LastModifiedAsync(created.GetProperty("userId").GetString()!)).ShouldBe(before);

        // The same action with a trailing slash is exempt from the email-verified gate too.
        using var slash = await api.SendAsync(HttpMethod.Get, "/api/users/binding/", unverified);
        (await ReadAsync(slash, HttpStatusCode.OK)).GetProperty("outcome").GetString().ShouldBe("unchanged");
    }

    [Fact]
    public async Task BindingStatus_IsNotProvisioned_ForAnUnboundLegacyAccountThatOnlySharesTheEmail()
    {
        // GET resolves by the session's issuer and subject only: an unbound legacy account with the same verified
        // email (which PUT may still refuse, for example as email_ambiguous) is not a binding.
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var (subject, email) = NewAccount();
        await SeedLegacyUserAsync(email);

        using var status = await api.SendAsync(HttpMethod.Get, "/api/users/binding", api.Token(subject, email));

        (await ReadAsync(status, HttpStatusCode.Conflict)).GetProperty("code").GetString()
            .ShouldBe("profile_not_provisioned");
    }

    [Fact]
    public async Task ADeletedAccountBoundToThisIdentity_IsAccountDeleted_EvenAfterAnEmailChange()
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var (subject, email) = NewAccount();
        var created = await ReadAsync(await api.PutUserAsync(api.Token(subject, email), email, subject),
            HttpStatusCode.OK);
        await using (var db = database.CreateContext())
            (await db.Users.Where(u => u.Id == created.GetProperty("userId").GetString())
                .ExecuteUpdateAsync(s => s.SetProperty(u => u.IsDeleted, true))).ShouldBe(1);
        var changed = "changed-" + email;

        using var refused = await api.PutUserAsync(api.Token(subject, changed), changed, subject);

        (await ReadAsync(refused, HttpStatusCode.Conflict)).GetProperty("code").GetString().ShouldBe("account_deleted");
    }

    [Theory]
    [InlineData("email_bound_to_other_identity")]
    [InlineData("email_ambiguous")]
    [InlineData("account_deleted")]
    public async Task AnUnverifiedCaller_LearnsNothingAboutAnotherAccountsState(string state)
    {
        // Until the caller proves the address, every email-matched refusal is the same email_not_verified.
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var (subject, email) = NewAccount();
        switch (state)
        {
            case "email_bound_to_other_identity":
                var (owner, _) = NewAccount();
                using (var first = await api.PutUserAsync(api.Token(owner, email), email, owner))
                    first.StatusCode.ShouldBe(HttpStatusCode.OK);
                break;
            case "email_ambiguous":
                await SeedLegacyUserAsync(email);
                await SeedLegacyUserAsync(email.ToUpperInvariant());
                break;
            default:
                await SeedLegacyUserAsync(email, deleted: true);
                break;
        }

        using var refused = await api.PutUserAsync(api.Token(subject, email, emailVerified: false), email, subject,
            emailVerified: false);

        (await ReadAsync(refused, HttpStatusCode.Conflict)).GetProperty("code").GetString()
            .ShouldBe("email_not_verified");
    }

    [Theory]
    [InlineData("email_bound_to_other_identity")]
    [InlineData("email_ambiguous")]
    [InlineData("account_deleted")]
    [InlineData("email_not_verified")]
    [InlineData("profile_deleted")]
    public async Task EveryRefusal_IsA409ProblemWithAStableCode(string code)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var (subject, email) = NewAccount();
        var emailVerified = true;
        switch (code)
        {
            case "email_bound_to_other_identity":
                var (owner, _) = NewAccount();
                using (var first = await api.PutUserAsync(api.Token(owner, email), email, owner))
                    first.StatusCode.ShouldBe(HttpStatusCode.OK);
                break;
            case "email_ambiguous":
                await SeedLegacyUserAsync(email);
                await SeedLegacyUserAsync(email.ToUpperInvariant());
                break;
            case "account_deleted":
                await SeedLegacyUserAsync(email, deleted: true);
                break;
            case "email_not_verified":
                await SeedLegacyUserAsync(email);
                emailVerified = false;
                break;
            case "profile_deleted":
                using (var bound = await api.PutUserAsync(api.Token(subject, email), email, subject))
                    bound.StatusCode.ShouldBe(HttpStatusCode.OK);
                await using (var db = database.CreateContext())
                    (await db.Profiles.Where(p => p.Email == email)
                        .ExecuteUpdateAsync(s => s.SetProperty(p => p.IsDeleted, true))).ShouldBe(1);
                break;
            default:
                throw new ArgumentOutOfRangeException(nameof(code), code, "No arrangement for this refusal code.");
        }

        using var refused = await api.PutUserAsync(api.Token(subject, email, emailVerified), email, subject,
            emailVerified);

        var problem = await ReadAsync(refused, HttpStatusCode.Conflict);
        problem.GetProperty("code").GetString().ShouldBe(code);
        problem.GetProperty("status").GetInt32().ShouldBe(409);
        problem.GetProperty("title").GetString().ShouldNotBeNullOrWhiteSpace();
    }

    private static async Task<JsonElement> ReadAsync(HttpResponseMessage response, HttpStatusCode expected)
    {
        using (response)
        {
            var body = await response.Content.ReadAsStringAsync();
            response.StatusCode.ShouldBe(expected, body);
            body.ShouldNotBeNullOrWhiteSpace();
            return JsonDocument.Parse(body).RootElement.Clone();
        }
    }

    private async Task<DateTime?> LastModifiedAsync(string userId)
    {
        await using var db = database.CreateContext();
        return await db.Users.AsNoTracking().Where(u => u.Id == userId).Select(u => u.LastModified).SingleAsync();
    }

    private async Task SeedLegacyUserAsync(string email, bool deleted = false)
    {
        await using var db = database.CreateContext();
        var key = Guid.NewGuid().ToString("N");
        var user = new User { Email = email, Username = key, ProviderId = key, FirstName = "Legacy", LastName = "User",
            IsEmailVerified = true, IsDeleted = deleted };
        db.Profiles.Add(new Profile { User = user, Email = email, Username = key, FirstName = "Legacy",
            LastName = "User", IsDeleted = deleted });
        await db.SaveChangesAsync();
    }

    private static (string Subject, string Email) NewAccount()
    {
        var subject = Guid.NewGuid().ToString("N");
        return (subject, $"{subject}@binding.test");
    }
}

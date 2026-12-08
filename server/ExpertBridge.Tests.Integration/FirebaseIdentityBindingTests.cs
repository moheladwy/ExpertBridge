using System.Net;
using ExpertBridge.Core.Entities.Users;
using Microsoft.EntityFrameworkCore;

namespace ExpertBridge.Tests.Integration;

/// <summary>Exercises the account synchronization route and persisted Firebase bindings.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class FirebaseIdentityBindingTests(PostgresFixture database)
{
    [Fact]
    public async Task NewRegistrationBindsTheSignedSubjectAndKeepsTheSameUserWhenTokenEmailChanges()
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var uid = Guid.NewGuid().ToString("N");
        var firstEmail = $"{uid}@example.test";
        var changedEmail = $"changed-{uid}@example.test";
        using var first = await api.PutUserAsync(api.Token(uid, firstEmail), firstEmail, uid);
        first.StatusCode.ShouldBe(HttpStatusCode.OK, await first.Content.ReadAsStringAsync());

        await using var db = database.CreateContext();
        var original = await db.Users.AsNoTracking().Include(u => u.Profile).SingleAsync(u => u.Email == firstEmail);
        original.Profile.UserId.ShouldBe(original.Id);

        using var changed = await api.PutUserAsync(api.Token(uid, changedEmail), changedEmail, uid);
        changed.StatusCode.ShouldBe(HttpStatusCode.OK, await changed.Content.ReadAsStringAsync());
        var matching = await db.Users.AsNoTracking().Where(u => u.ProviderId == uid).SingleAsync();
        matching.Id.ShouldBe(original.Id);
        (await db.Users.AnyAsync(u => u.Email == changedEmail && u.Id != original.Id)).ShouldBeFalse();
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RegistrationAndProfileSyncCannotReplaceASignedSubjectWithProviderId(bool existing)
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var uid = Guid.NewGuid().ToString("N");
        var email = $"{uid}@example.test";
        var token = api.Token(uid, email);
        if (existing)
        {
            using var created = await api.PutUserAsync(token, email, uid);
            created.StatusCode.ShouldBe(HttpStatusCode.OK, await created.Content.ReadAsStringAsync());
        }

        using var rejected = await api.PutUserAsync(token, email, $"different-{uid}");
        rejected.StatusCode.ShouldBe(HttpStatusCode.Unauthorized);
        await using var db = database.CreateContext();
        var row = await db.Users.AsNoTracking().SingleOrDefaultAsync(u => u.Email == email);
        row?.ProviderId.ShouldBe(existing ? uid : null);
    }

    [Fact]
    public async Task EmailPasswordSignupCanProvisionBeforeEmailVerificationButCannotAssertVerifiedEmail()
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var uid = Guid.NewGuid().ToString("N");
        var email = $"{uid}@example.test";
        using var created = await api.PutUserAsync(api.Token(uid, email, emailVerified: false), email, providerId: null);
        created.StatusCode.ShouldBe(HttpStatusCode.OK, await created.Content.ReadAsStringAsync());
        await using var db = database.CreateContext();
        var initial = await db.Users.AsNoTracking().SingleAsync(u => u.Email == email);
        initial.ProviderId.ShouldBe(uid);
        initial.IsEmailVerified.ShouldBeFalse();

        using var updated = await api.PutUserAsync(api.Token(uid, email), email, uid, emailVerified: false);
        updated.StatusCode.ShouldBe(HttpStatusCode.OK);
        (await db.Users.AsNoTracking().SingleAsync(u => u.Id == initial.Id)).IsEmailVerified.ShouldBeTrue();
    }

    [Fact]
    public async Task ASecondValidatedSubjectCannotTakeOverAnExistingBoundEmail()
    {
        await using var api = await OwnerDeleteApi.StartAsync(database);
        var uid = Guid.NewGuid().ToString("N");
        var email = $"{uid}@example.test";
        using var created = await api.PutUserAsync(api.Token(uid, email), email, uid);
        created.StatusCode.ShouldBe(HttpStatusCode.OK);

        var other = $"other-{uid}";
        using var rejected = await api.PutUserAsync(api.Token(other, email), email, other);
        rejected.StatusCode.ShouldBe(HttpStatusCode.Conflict);
        await using var db = database.CreateContext();
        (await db.Users.AsNoTracking().SingleAsync(u => u.Email == email)).ProviderId.ShouldBe(uid);
    }
}
using ExpertBridge.Core.Entities.Users;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace ExpertBridge.Tests.Integration;

/// <summary>Verifies database-level binding cardinality and immutability.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class FirebaseIdentityBindingSchemaTests(PostgresFixture database)
{
    [Fact]
    public async Task DatabaseEnforcesOneUserPerIssuerSubjectAndOneBindingPerUser()
    {
        var (first, second, uid) = await SeedAsync();
        await using var db = database.CreateContext();
        var duplicate = await Should.ThrowAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
            INSERT INTO "FirebaseIdentityBindings" ("UserId", "Issuer", "Subject")
            VALUES ({second}, {OwnerDeleteApi.Issuer}, {uid})
            """));
        duplicate.SqlState.ShouldBe(PostgresErrorCodes.UniqueViolation);

        var multiple = await Should.ThrowAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
            INSERT INTO "FirebaseIdentityBindings" ("UserId", "Issuer", "Subject")
            VALUES ({first}, {OwnerDeleteApi.Issuer}, 'a-distinct-subject')
            """));
        multiple.SqlState.ShouldBe(PostgresErrorCodes.UniqueViolation);

        var otherIssuer = "https://securetoken.google.com/other-project";
        (await db.Database.ExecuteSqlAsync($"""
            INSERT INTO "FirebaseIdentityBindings" ("UserId", "Issuer", "Subject") VALUES ({second}, {otherIssuer}, {uid})
            """)).ShouldBe(1);
    }

    [Fact]
    public async Task EveryContentTriggerFunctionPinsItsSearchPath()
    {
        // Trigger functions created by the content migrations (not by extensions) must not resolve names via the
        // caller's search_path. (The per-row SQL helper has_public_comment_ancestry schema-qualifies its tables instead.)
        await using var db = database.CreateContext();
        var unpinned = await db.Database.SqlQuery<string>($"""
            SELECT p.proname AS "Value" FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype = 'trigger'::regtype
                AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
                AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) c WHERE c LIKE 'search_path=%')
            ORDER BY 1
            """).ToListAsync();
        unpinned.ShouldBeEmpty();
        (await db.Database.SqlQuery<string>($"""
            SELECT array_to_string(proconfig, ',') AS "Value" FROM pg_proc
            WHERE proname = 'reject_firebase_identity_binding_change' AND pronamespace = 'public'::regnamespace
            """).SingleAsync()).ShouldBe("search_path=pg_catalog");
    }

    [Fact]
    public async Task DatabaseCannotModifyOrRemoveAnEstablishedBindingThroughOrdinaryDml()
    {
        var (first, second, _) = await SeedAsync();
        await using var db = database.CreateContext();
        var changed = await Should.ThrowAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
            UPDATE "FirebaseIdentityBindings" SET "Subject" = 'a-changed-subject' WHERE "UserId" = {first}
            """));
        changed.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        var moved = await Should.ThrowAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
            UPDATE "FirebaseIdentityBindings" SET "UserId" = {second} WHERE "UserId" = {first}
            """));
        moved.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
        var removed = await Should.ThrowAsync<PostgresException>(() => db.Database.ExecuteSqlAsync($"""
            DELETE FROM "FirebaseIdentityBindings" WHERE "UserId" = {first}
            """));
        removed.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);

        var truncate = await Should.ThrowAsync<PostgresException>(() => db.Database.ExecuteSqlRawAsync(
            "TRUNCATE TABLE \"FirebaseIdentityBindings\""));
        truncate.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
    }

    private async Task<(string FirstId, string SecondId, string Uid)> SeedAsync()
    {
        static User NewUser(string provider, FirebaseIdentityBinding? binding) => new()
        {
            ProviderId = provider, Username = provider, Email = $"{provider}@example.test", FirstName = "Test",
            LastName = "Owner", FirebaseIdentityBinding = binding
        };

        var uid = Guid.NewGuid().ToString("N");
        var first = NewUser(uid, new FirebaseIdentityBinding(OwnerDeleteApi.Issuer, uid));
        var second = NewUser($"second-{uid}", null);
        await using var db = database.CreateContext();
        db.Users.AddRange(first, second);
        await db.SaveChangesAsync();
        return (first.Id, second.Id, uid);
    }
}
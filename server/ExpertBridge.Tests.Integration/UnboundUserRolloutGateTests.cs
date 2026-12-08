using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using Npgsql;

namespace ExpertBridge.Tests.Integration;

/// <summary>The operator rollout-gate query for the owner-delete email fallback, run against the real schema.</summary>
public sealed class UnboundUserRolloutGateTests(PostgresFixture database) : IClassFixture<PostgresFixture>
{
    [Fact]
    public async Task CountsActiveUnboundAccountsAndThoseTheFallbackCannotResolve()
    {
        var sql = await File.ReadAllTextAsync(RepositoryFile("deployment/postgresql/unbound-active-users.sql"));
        var before = await RunAsync(sql);
        var shared = $"{Guid.NewGuid():N}@example.test";
        var withDeletedTwin = Unique();
        await using (var db = database.CreateContext())
        {
            db.Profiles.AddRange(
                Account(Unique(), bound: true), // bound: never counted
                Account(Unique()), // active and unbound
                Account(Unique(), userDeleted: true), // deleted: excluded
                Account(Unique(), profileDeleted: true), // no active profile: excluded
                Account(shared), // two active unbound case variants: counted and ambiguous
                Account(shared.ToUpperInvariant()),
                Account(withDeletedTwin), // active unbound: counted, and ambiguous because of the deleted twin below
                Account(withDeletedTwin.ToUpperInvariant(), userDeleted: true));
            await db.SaveChangesAsync();
        }

        var after = await RunAsync(sql);
        (after.Unbound - before.Unbound).ShouldBe(4);
        (after.Ambiguous - before.Ambiguous).ShouldBe(3);
    }

    private static string Unique() => $"{Guid.NewGuid():N}@example.test";

    private static Profile Account(string email, bool bound = false, bool userDeleted = false, bool profileDeleted = false)
    {
        var key = Guid.NewGuid().ToString("N");
        var user = new User
        {
            Email = email, Username = key, ProviderId = key, FirstName = "Gate", LastName = "Fixture",
            IsDeleted = userDeleted,
            FirebaseIdentityBinding = bound ? new FirebaseIdentityBinding("https://securetoken.google.com/gate", key) : null
        };
        return new Profile
        {
            User = user, Email = email, Username = key, FirstName = "Gate", LastName = "Fixture", IsDeleted = profileDeleted
        };
    }

    private async Task<(long Unbound, long Ambiguous)> RunAsync(string sql)
    {
        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync();
#pragma warning disable CA2100 // The reviewed, parameterless operator query from the repository is the subject under test.
        await using var command = new NpgsqlCommand(sql, connection);
#pragma warning restore CA2100
        await using var reader = await command.ExecuteReaderAsync();
        (await reader.ReadAsync()).ShouldBeTrue();
        var result = (reader.GetInt64(reader.GetOrdinal("unbound_active_users")),
            reader.GetInt64(reader.GetOrdinal("unbound_ambiguous_email_users")));
        (await reader.ReadAsync()).ShouldBeFalse();
        return result;
    }

    private static string RepositoryFile(string relative)
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, relative);
            if (File.Exists(candidate)) return candidate;
        }
        throw new FileNotFoundException(relative);
    }
}

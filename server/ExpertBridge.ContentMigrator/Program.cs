using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Npgsql;

const string connectionVariable = "EXPERTBRIDGE_CONTENT_MIGRATOR_CONNECTION";
if (args is not ["apply"])
{
    await Console.Error.WriteLineAsync($"Usage: ExpertBridge.ContentMigrator apply (set {connectionVariable} via the deployment secret store).");
    return 2;
}

var secret = Environment.GetEnvironmentVariable(connectionVariable);
if (string.IsNullOrWhiteSpace(secret))
{
    await Console.Error.WriteLineAsync($"Missing {connectionVariable}. Runtime connection settings are not used by this tool.");
    return 2;
}

try
{
    var connection = new NpgsqlConnectionStringBuilder(secret) { SearchPath = "public" };
    if (string.IsNullOrWhiteSpace(connection.Host) || string.IsNullOrWhiteSpace(connection.Database) ||
        string.IsNullOrWhiteSpace(connection.Username))
    {
        await Console.Error.WriteLineAsync($"{connectionVariable} must specify Host, Database, and Username.");
        return 2;
    }

    var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
        .UseNpgsql(connection.ConnectionString, postgres => postgres.UseVector()).Options;
    await using var db = new ExpertBridgeDbContext(options);
    await db.Database.MigrateAsync();
    await Console.Out.WriteLineAsync($"Content schema is current: {db.Database.GetMigrations().Last()}.");
    return 0;
}
catch (Exception error) when (error is NpgsqlException or ArgumentException or InvalidOperationException or TimeoutException)
{
    // Provider messages can contain connection details. Report only a safe diagnostic identifier.
    var diagnostic = error is PostgresException postgres ? $"SQLSTATE {postgres.SqlState}" : error.GetType().Name;
    await Console.Error.WriteLineAsync($"Content migration failed ({diagnostic}). Verify the target content database, pgvector, and migration owner's privileges.");
    return 1;
}

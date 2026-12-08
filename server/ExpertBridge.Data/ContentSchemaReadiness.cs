using System.Data.Common;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Npgsql;

namespace ExpertBridge.Data;

/// <summary>Read-only content migration verification for all runtime hosts.</summary>
public static class ContentSchemaReadiness
{
    /// <summary>Fails startup before serving requests or starting background work on an outdated content schema.</summary>
    public static async Task VerifyContentSchemaAtStartupAsync(this IHost host, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(host);
        var environment = host.Services.GetRequiredService<IHostEnvironment>();
        if (environment.IsDevelopment() || environment.IsEnvironment("Testing"))
        {
            return;
        }

        var factory = host.Services.GetRequiredService<IDbContextFactory<ExpertBridgeDbContext>>();
        await using var db = factory.CreateDbContext();
        var required = db.Database.GetMigrations().ToArray();
        var applied = new HashSet<string>(StringComparer.Ordinal);
        try
        {
            // Never call IMigrator, acquire its migration lock, or trust a history table from another search-path schema.
            var connection = db.Database.GetDbConnection();
            await connection.OpenAsync(cancellationToken);
            await using var command = connection.CreateCommand();
            command.CommandText = "SELECT \"MigrationId\" FROM public.\"__EFMigrationsHistory\"";
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                applied.Add(reader.GetString(0));
            }
        }
        catch (PostgresException error) when (error.SqlState is PostgresErrorCodes.UndefinedTable or PostgresErrorCodes.InvalidSchemaName)
        {
            throw NotReady($"content migration history public.\"__EFMigrationsHistory\" is missing; required version: {required[^1]}.");
        }
        catch (PostgresException error) when (error.SqlState == PostgresErrorCodes.InsufficientPrivilege)
        {
            throw NotReady("the runtime role cannot read public.\"__EFMigrationsHistory\"; verify CONNECT, schema USAGE, and history SELECT grants.");
        }
        catch (DbException error)
        {
            // Do not surface provider details (host/database/user names and other connection details).
            throw NotReady($"cannot read content migration history (SQLSTATE {error.SqlState ?? "unavailable"}); verify the runtime connection.");
        }
        catch (Exception error) when (error is InvalidOperationException or ArgumentException)
        {
            throw NotReady("cannot open the configured content database; verify ConnectionStrings:Postgresql.");
        }

        var missing = required.Where(migration => !applied.Contains(migration)).ToArray();
        if (missing.Length != 0)
        {
            throw NotReady($"missing required migrations: {string.Join(", ", missing)}.");
        }
    }

    private static InvalidOperationException NotReady(string problem) => new(
        $"Content schema is not ready: {problem} Apply ExpertBridge.ContentMigrator with the authorized content migration role before starting this host.");
}

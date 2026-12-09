// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.InteropServices;
using ExpertBridge.Application.Services;
using ExpertBridge.Core.Entities.ContentDeletion;
using ExpertBridge.Core.Entities.Profiles;
using ExpertBridge.Core.Entities.Users;
using ExpertBridge.Data;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Pgvector.EntityFrameworkCore;
using Testcontainers.PostgreSql;

namespace ExpertBridge.Tests.Integration;

/// <summary>Exercises the forward migration over legacy records, not just creation on an empty database.</summary>
public sealed class ContentDeletionAuditUpgradeTests
{
    /// <summary>Keeps unknown history separate from attributed events; does not invent an actor or a timestamp.</summary>
    [Fact]
    public async Task Upgrade_PreservesLegacyDeletionEvidenceAndClearsStaleActiveTime()
    {
        await using var container = new PostgreSqlBuilder("pgvector/pgvector:pg18").Build();
        await container.StartAsync();
        var migrateConnection = await ProvisionMigrationOwnerAsync(container.GetConnectionString());
        var options = new DbContextOptionsBuilder<ExpertBridgeDbContext>()
            .UseNpgsql(migrateConnection, x => x.UseVector())
            .Options;
        await using var db = new ExpertBridgeDbContext(options);
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261206100000_AddJobAcceptanceLinks");
        var runtimeConnection = await ProvisionRuntimeLoginAsync(container.GetConnectionString());
        using (var oldRuntime = BuildRuntimeHost(runtimeConnection))
        {
            var failure = await Assert.ThrowsAsync<InvalidOperationException>(
                () => oldRuntime.VerifyContentSchemaAtStartupAsync());
            Assert.Contains("missing required migrations: 20261207102951_AddContentDeletionAudit", failure.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("disposable-runtime-secret", failure.ToString(), StringComparison.Ordinal);
        }

        var user = new User
        {
            Id = "legacy-user", ProviderId = "legacy-provider", Username = "legacy-user",
            Email = "legacy-user@example.test", FirstName = "Legacy", LastName = "User"
        };
        var profile = new Profile
        {
            Id = "legacy-profile", User = user, Username = user.Username, Email = user.Email,
            FirstName = user.FirstName, LastName = user.LastName
        };
        db.Add(profile);
        await db.SaveChangesAsync();

        var recordedTime = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO "Posts" ("Id", "AuthorId", "Title", "Content", "CreatedAt", "DeletedAt",
                "IsDeleted", "IsProcessed", "IsSafeContent", "IsTagged")
            VALUES ('hidden-post', {profile.Id}, 'title', 'body', {recordedTime}, {recordedTime}, true, true, true, false),
                   ('live-post', {profile.Id}, 'title', 'body', {recordedTime}, {recordedTime}, false, true, true, false),
                   ('raw-hide-post', {profile.Id}, 'title', 'body', {recordedTime}, NULL, false, true, true, false);
            """);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO "Comments" ("Id", "AuthorId", "PostId", "Content", "CreatedAt", "DeletedAt",
                "IsDeleted", "IsProcessed", "IsSafeContent")
            VALUES ('hidden-comment', {profile.Id}, 'hidden-post', 'body', {recordedTime}, NULL, true, true, true);
            """);

        await RunContentMigratorAsync(migrateConnection);
        db.Database.HasPendingModelChanges().ShouldBeFalse();
        var persistedLegacyUser = await db.Users.AsNoTracking().Include(u => u.FirebaseIdentityBinding)
            .SingleAsync(u => u.Id == user.Id);
        persistedLegacyUser.ProviderId.ShouldBe("legacy-provider");
        persistedLegacyUser.FirebaseIdentityBinding.ShouldBeNull();
        var history = await db.ContentDeletionAuditEvents.OrderBy(x => x.TargetKind).ToListAsync();
        history.Count.ShouldBe(2);
        history.ShouldAllBe(x => x.Action == ContentDeletionAction.LegacyUnknown && x.ActorId == null &&
            x.ActorType == null);
        history[0].TargetId.ShouldBe("hidden-post");
        history[0].OccurredAt.ShouldBe(recordedTime);
        history[1].TargetId.ShouldBe("hidden-comment");
        history[1].OccurredAt.ShouldBeNull();

        var hiddenPost = await db.Posts.IgnoreQueryFilters().SingleAsync(p => p.Id == "hidden-post");
        hiddenPost.CurrentDeletionEventId.ShouldBeNull();
        hiddenPost.DeletedAt.ShouldBe(recordedTime);
        hiddenPost.ModerationGeneration.ShouldBe(1);
        var visiblePost = await db.Posts.SingleAsync(p => p.Id == "live-post");
        visiblePost.DeletedAt.ShouldBeNull();
        visiblePost.ModerationGeneration.ShouldBe(1);
        (await db.Comments.IgnoreQueryFilters().SingleAsync(c => c.Id == "hidden-comment")).ModerationGeneration.ShouldBe(1);
        (await db.ContentDeletionMediaManifests.AnyAsync()).ShouldBeFalse();
        (await db.ModerationTransitionIntents.AnyAsync()).ShouldBeFalse();

        await ApplyRuntimeGrantsAsync(container);
        await VerifyRuntimeBoundaryAsync(runtimeConnection, user.Id);
        await VerifyGrantsRejectMembershipInMigrationRoleAsync(container);
    }

    private static async Task<string> ProvisionRuntimeLoginAsync(string bootstrapConnection)
    {
        await using var dba = new NpgsqlConnection(bootstrapConnection);
        await dba.OpenAsync();
        await using var setup = new NpgsqlCommand("""
            CREATE ROLE content_runtime LOGIN PASSWORD 'disposable-runtime-secret'
                NOSUPERUSER NOCREATEDB NOCREATEROLE;
            -- Ordinary DML on already deployed content tables is managed by the operator.
            GRANT SELECT, UPDATE ON public."Posts" TO content_runtime;
            GRANT SELECT ON public."Profiles", public."Users", public."__EFMigrationsHistory" TO content_runtime;
            """, dba);
        await setup.ExecuteNonQueryAsync();
        return new NpgsqlConnectionStringBuilder(bootstrapConnection)
        {
            Username = "content_runtime", Password = "disposable-runtime-secret"
        }.ConnectionString;
    }

    private static async Task ApplyRuntimeGrantsAsync(PostgreSqlContainer container)
    {
        var path = Path.Combine(AppContext.BaseDirectory, "content-runtime-grants.sql");
        Assert.True(File.Exists(path), "The explicit runtime-grants artifact is missing.");
        var script = await File.ReadAllTextAsync(path);
        var grants = await container.ExecScriptAsync($"\\set runtime_role content_runtime\n\\set notification_receipts_worker 0\n{script}");
        Assert.True(grants.ExitCode == 0, grants.Stderr);
    }

    private static async Task VerifyGrantsRejectMembershipInMigrationRoleAsync(PostgreSqlContainer container)
    {
        var path = Path.Combine(AppContext.BaseDirectory, "content-runtime-grants.sql");
        var script = await File.ReadAllTextAsync(path);
        var grants = await container.ExecScriptAsync($"""
            CREATE ROLE unsafe_runtime LOGIN NOINHERIT;
            GRANT content_migrator TO unsafe_runtime;
            \set runtime_role unsafe_runtime
            \set notification_receipts_worker 0
            {script}
            """);
        Assert.NotEqual(0, grants.ExitCode);
        Assert.Contains("Unsafe content runtime role", grants.Stderr, StringComparison.Ordinal);
        await using var verify = new NpgsqlConnection(container.GetConnectionString());
        await verify.OpenAsync();
        await using var query = new NpgsqlCommand("""
            SELECT has_table_privilege('unsafe_runtime', 'public."ContentDeletionAuditEvents"', 'INSERT')
            """, verify);
        Assert.Equal(false, await query.ExecuteScalarAsync());
    }

    [SuppressMessage("Security", "CA2100:Review SQL queries for security vulnerabilities", Justification = "Denied commands are static test literals.")]
    private static async Task VerifyRuntimeBoundaryAsync(string runtimeConnection, string userId)
    {
        var readOnlyConnection = new NpgsqlConnectionStringBuilder(runtimeConnection)
        {
            Options = "-c default_transaction_read_only=on"
        };
        using (var readOnlyRuntime = BuildRuntimeHost(readOnlyConnection.ConnectionString))
        {
            await readOnlyRuntime.VerifyContentSchemaAtStartupAsync();
        }

        using var runtime = BuildRuntimeHost(runtimeConnection);
        var factory = runtime.Services.GetRequiredService<IDbContextFactory<ExpertBridgeDbContext>>();
        var op = Guid.NewGuid();
        var result = await new OwnerDeleteContentCommand(factory).ExecuteAsync(ContentDeletionTargetKind.Post, "live-post", userId, op);
        Assert.Equal(OwnerDeleteContentResult.NoContent, result);
        await using var readback = factory.CreateDbContext();
        var audit = await readback.ContentDeletionAuditEvents.SingleAsync(e => e.OperationId == op);
        Assert.Equal(ContentDeletionActorType.User, audit.ActorType);
        Assert.Equal(audit.Id, (await readback.Posts.IgnoreQueryFilters().SingleAsync(p => p.Id == "live-post")).CurrentDeletionEventId);

        await using var login = new NpgsqlConnection(runtimeConnection);
        await login.OpenAsync();
        await using (var owner = new NpgsqlCommand("""
            SELECT current_user = 'content_runtime' AND tableowner = 'content_migrator'
            FROM pg_tables WHERE schemaname = 'public' AND tablename = 'ContentDeletionAuditEvents'
            """, login))
        {
            Assert.Equal(true, await owner.ExecuteScalarAsync());
        }

        foreach (var sql in new[]
        {
            """UPDATE public."ContentDeletionAuditEvents" SET "Reason" = NULL""",
            """DELETE FROM public."ContentDeletionAuditEvents" WHERE false""",
            "TRUNCATE TABLE public.\"ContentDeletionAuditEvents\"",
            """ALTER TABLE public."ContentDeletionAuditEvents" DISABLE TRIGGER content_deletion_audit_append_only""",
            "CREATE TABLE public.runtime_must_not_create(id int)",
            "CREATE SCHEMA runtime_must_not_create",
            """DELETE FROM public."__EFMigrationsHistory" WHERE false"""
        })
        {
            await using var denied = new NpgsqlCommand(sql, login);
            var error = await Assert.ThrowsAsync<PostgresException>(() => denied.ExecuteNonQueryAsync());
            Assert.Equal(PostgresErrorCodes.InsufficientPrivilege, error.SqlState);
            Assert.DoesNotContain("append-only", error.MessageText, StringComparison.Ordinal); // Denied by ACL, not merely by the trigger.
        }

        // The runtime keeps ordinary UPDATE on content rows, but cannot hide or unhide outside the audited commands:
        // not a raw hide, not un-hiding an owner deletion, and not un-hiding a legacy (unknown) hide.
        foreach (var sql in new[]
        {
            """UPDATE public."Posts" SET "IsDeleted" = true, "DeletedAt" = now() WHERE "Id" = 'raw-hide-post'""",
            """
            UPDATE public."Posts" SET "IsDeleted" = false, "DeletedAt" = NULL, "DeletedBy" = NULL, "DeletedByActorId" = NULL,
                "DeletionReason" = NULL, "CurrentDeletionEventId" = NULL WHERE "Id" = 'live-post'
            """,
            """UPDATE public."Posts" SET "IsDeleted" = false, "DeletedAt" = NULL WHERE "Id" = 'hidden-post'"""
        })
        {
            await using var denied = new NpgsqlCommand(sql, login);
            var error = await Assert.ThrowsAsync<PostgresException>(() => denied.ExecuteNonQueryAsync());
            Assert.True(error.SqlState == PostgresErrorCodes.CheckViolation, $"{error.SqlState} {error.MessageText} for {sql}");
        }
        await using (var visibility = new NpgsqlCommand("""
            SELECT string_agg("Id" || ':' || "IsDeleted", ',' ORDER BY "Id") FROM public."Posts"
            """, login))
        {
            Assert.Equal("hidden-post:true,live-post:true,raw-hide-post:false", await visibility.ExecuteScalarAsync());
        }
    }

    private static IHost BuildRuntimeHost(string connectionString)
    {
        var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings
        {
            EnvironmentName = Environments.Production,
            DisableDefaults = true
        });
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Postgresql"] = connectionString
        });
        builder.Services.AddDatabase(builder.Configuration);
        return builder.Build();
    }

    private static async Task<string> ProvisionMigrationOwnerAsync(string bootstrapConnection)
    {
        await using var dba = new NpgsqlConnection(bootstrapConnection);
        await dba.OpenAsync();
        // pgvector is not a trusted extension; bootstrap it separately as a DBA.
        await using var setup = new NpgsqlCommand("""
            CREATE EXTENSION IF NOT EXISTS vector;
            CREATE ROLE content_migrator LOGIN PASSWORD 'disposable-migration-secret'
                NOSUPERUSER NOCREATEDB NOCREATEROLE;
            """, dba);
        await setup.ExecuteNonQueryAsync();
        await using var grant = new NpgsqlCommand("GRANT USAGE, CREATE ON SCHEMA public TO content_migrator", dba);
        await grant.ExecuteNonQueryAsync();
        return new NpgsqlConnectionStringBuilder(bootstrapConnection)
        {
            Username = "content_migrator", Password = "disposable-migration-secret"
        }.ConnectionString;
    }

    private static async Task RunContentMigratorAsync(string connectionString)
    {
        var assembly = Path.Combine(AppContext.BaseDirectory, "ExpertBridge.ContentMigrator.dll");
        Assert.True(File.Exists(assembly), "The isolated content migration executable is missing from the test output.");
        var dotnet = Path.GetFullPath(Path.Combine(RuntimeEnvironment.GetRuntimeDirectory(), "..", "..", "..",
            OperatingSystem.IsWindows() ? "dotnet.exe" : "dotnet"));
        var launch = new ProcessStartInfo(dotnet) { RedirectStandardOutput = true, RedirectStandardError = true };
        launch.ArgumentList.Add("exec");
        launch.ArgumentList.Add("--runtimeconfig");
        launch.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "ExpertBridge.Tests.Integration.runtimeconfig.json"));
        launch.ArgumentList.Add("--depsfile");
        launch.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "ExpertBridge.Tests.Integration.deps.json"));
        launch.ArgumentList.Add(assembly);
        launch.ArgumentList.Add("apply");
        launch.Environment["EXPERTBRIDGE_CONTENT_MIGRATOR_CONNECTION"] = connectionString;
        using var migrator = Process.Start(launch)!;
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(2));
        var output = migrator.StandardOutput.ReadToEndAsync(deadline.Token);
        var errors = migrator.StandardError.ReadToEndAsync(deadline.Token);
        await migrator.WaitForExitAsync(deadline.Token);
        Assert.True(migrator.ExitCode == 0, $"Migrator exit status {migrator.ExitCode}: {await errors}");
        Assert.Contains("Content schema is current", await output, StringComparison.Ordinal);
        Assert.Empty(await errors);
    }
}

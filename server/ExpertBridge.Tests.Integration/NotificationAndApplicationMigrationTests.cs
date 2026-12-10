// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.InteropServices;
using ExpertBridge.Data;
using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Npgsql;
using Testcontainers.PostgreSql;

namespace ExpertBridge.Tests.Integration;

public sealed class NotificationAndApplicationMigrationTests
{
    private const string Previous = "20261208120000_GuardContentVisibilityTransitions";
    private const string Current = "20261209120000_AddNotificationDeliveryReceipts";
    private const string RejectionAdded = "20261209121000_AddJobApplicationRejection";
    private const string RejectionValidated = "20261209122000_ValidateJobApplicationRejection";
    // Generated per run for the disposable runtime logins created by this fixture.
    private static readonly string DisposablePassword = Guid.NewGuid().ToString("N");

    [Fact]
    public async Task Upgrade_PreservesLegacyInboxAndApplicationSourcesAndUpdatesReadinessGate()
    {
        await using var container = new PostgreSqlBuilder("pgvector/pgvector:pg18").Build();
        await container.StartAsync();
        await using var dba = new NpgsqlConnection(container.GetConnectionString());
        await dba.OpenAsync();
        await ExecuteAsync(dba, $"""
            CREATE EXTENSION vector;
            CREATE ROLE receipt_migrator LOGIN PASSWORD '{DisposablePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE;
            GRANT USAGE, CREATE ON SCHEMA public TO receipt_migrator;
            CREATE ROLE receipt_worker LOGIN PASSWORD '{DisposablePassword}';
            CREATE ROLE receipt_api LOGIN PASSWORD '{DisposablePassword}';
            CREATE ROLE receipt_admin LOGIN PASSWORD '{DisposablePassword}';
            """);
        var owner = ConnectionFor(container, "receipt_migrator");
        await using var db = CreateContext(owner);
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync(Previous);
        await db.Database.ExecuteSqlAsync($"""
            INSERT INTO public."Notifications" ("Id", "RecipientId", "Message", "IsRead", "ActionUrl", "CreatedAt")
            VALUES ('legacy-read', 'old-profile', 'Old read notice', true, '/my-jobs/old', '2026-03-01 10:00:00+00'),
                   ('legacy-unread', 'old-profile', 'Old unread notice', false, null, '2026-03-02 10:00:00+00');
            """);
        await SeedLegacyApplicationSourcesAsync(db);
        await ExecuteAsync(dba, """
            GRANT USAGE ON SCHEMA public TO receipt_api, receipt_worker, receipt_admin;
            GRANT SELECT ON public."__EFMigrationsHistory" TO receipt_api;
            GRANT SELECT, INSERT ON public."Notifications" TO receipt_api;
            GRANT SELECT, INSERT, UPDATE ON public."Chats", public."Jobs", public."JobApplications", public."JobOffers" TO receipt_api;
            GRANT SELECT ON public."JobPostings" TO receipt_api;
            GRANT UPDATE ("Id") ON public."JobPostings" TO receipt_api;
            GRANT SELECT, INSERT, DELETE ON public."Notifications" TO receipt_worker;
            """);
        using (var preUpgrade = RuntimeHost(ConnectionFor(container, "receipt_api")))
        {
            var failure = await Assert.ThrowsAsync<InvalidOperationException>(
                () => preUpgrade.VerifyContentSchemaAtStartupAsync());
            failure.Message.ShouldContain($"missing required migrations: {Current}");
            failure.Message.ShouldContain(RejectionAdded);
            failure.Message.ShouldContain(RejectionValidated);
        }

        var instance = db.GetService<IMigrationsAssembly>().CreateMigration(
            db.GetService<IMigrationsAssembly>().Migrations[Current], db.Database.ProviderName!);
        var commands = db.GetService<IMigrationsSqlGenerator>().Generate(instance.UpOperations);
        var command = Assert.Single(commands);
        command.TransactionSuppressed.ShouldBeFalse();
        command.CommandText.ShouldContain("CREATE TABLE public.\"NotificationDeliveryReceipts\"");
        command.CommandText.ShouldNotContain("\"Notifications\"");
        await VerifyRejectionDdlAsync(db, dba, migrator, owner);
        // Validation already committed above, so resuming must only record history. Holding the lock VALIDATE needs
        // proves the migrator does not request it again (it would time out with 55P03 after 5 s).
        await using (var held = await dba.BeginTransactionAsync())
        {
            await ExecuteAsync(dba, """LOCK TABLE public."JobApplications" IN SHARE UPDATE EXCLUSIVE MODE""");
            await RunMigratorAsync(owner);
            await held.RollbackAsync();
        }

        (await db.Database.GetAppliedMigrationsAsync()).ShouldContain(RejectionValidated);
        await RunMigratorAsync(owner); // Current schema is a no-op.
        db.Database.HasPendingModelChanges().ShouldBeFalse();
        var applied = await db.Database.GetAppliedMigrationsAsync();
        applied.ShouldContain(Current);
        applied.ShouldContain(RejectionValidated);
        (await ScalarAsync(dba, """
            SELECT convalidated FROM pg_constraint WHERE conrelid = 'public."JobApplications"'::regclass
                AND conname = 'CK_JobApplications_RejectionRequiresNoJob'
            """)).ShouldBe(true);
        var applications = await db.JobApplications.AsNoTracking().OrderBy(a => a.Id).ToListAsync();
        applications.Select(a => a.JobId).ShouldBe(["legacy-job", null]);
        applications.Select(a => a.OfferedCost).ShouldBe([640m, 675m]);
        applications.ShouldAllBe(a => a.RejectedAt == null);
        (await db.Jobs.SingleAsync(j => j.Id == "legacy-job")).Title.ShouldBe("Legacy work");
        (await ScalarAsync(dba, """
            SELECT count(*) FROM public."NotificationDeliveryReceipts"
            """)).ShouldBe(0L);
        var legacy = await db.Notifications.AsNoTracking().Where(n => n.RecipientId == "old-profile")
            .OrderBy(n => n.Id).ToListAsync();
        legacy.Select(n => (n.Id, n.IsRead, n.Message, n.ActionUrl)).ShouldBe([
            ("legacy-read", true, "Old read notice", "/my-jobs/old"),
            ("legacy-unread", false, "Old unread notice", null)
        ]);
        var columns = await db.Database.SqlQuery<string>($"""
            SELECT column_name || ':' || data_type AS "Value" FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'NotificationDeliveryReceipts' ORDER BY ordinal_position
            """).ToListAsync();
        columns.ShouldBe(["BrokerMessageId:uuid", "ItemOrdinal:integer"]);
        (await ScalarAsync(dba, """
            SELECT count(*) FROM pg_constraint c JOIN pg_index i ON i.indexrelid = c.conindid
            WHERE c.conrelid = 'public."NotificationDeliveryReceipts"'::regclass AND c.contype = 'p'
              AND i.indisvalid AND c.convalidated AND pg_get_constraintdef(c.oid) = 'PRIMARY KEY ("BrokerMessageId", "ItemOrdinal")'
            """)).ShouldBe(1L);
        (await ScalarAsync(dba, """
            SELECT count(*) FROM pg_constraint WHERE conrelid = 'public."NotificationDeliveryReceipts"'::regclass
                AND contype NOT IN ('p', 'n')
            """)).ShouldBe(0L);
        await migrator.MigrateAsync(Previous);
        (await ScalarAsync(dba, """SELECT to_regclass('public."NotificationDeliveryReceipts"') IS NULL""")).ShouldBe(true);
        (await ScalarAsync(dba, """
            SELECT count(*) FROM information_schema.columns WHERE table_name = 'JobApplications' AND column_name = 'RejectedAt'
            """)).ShouldBe(0L);
        (await ScalarAsync(dba, """SELECT "JobId" FROM public."JobApplications" WHERE "Id" = 'legacy-hired'""")).ShouldBe("legacy-job");
        (await db.Notifications.CountAsync(n => n.RecipientId == "old-profile")).ShouldBe(2);
        await RunMigratorAsync(owner);
        await VerifyGrantsAsync(container, dba);
    }

    private static Task SeedLegacyApplicationSourcesAsync(ExpertBridgeDbContext db) => db.Database.ExecuteSqlAsync($"""
        INSERT INTO public."Users" ("Id", "CreatedAt", "Email", "FirstName", "LastName", "ProviderId", "Username", "IsBanned", "IsDeleted", "IsEmailVerified", "IsOnboarded")
        VALUES ('legacy-hirer-user', now(), 'legacy-hirer@example.test', 'Hirer', 'Legacy', 'legacy-hirer', 'legacy-hirer', false, false, true, true),
               ('legacy-worker-user', now(), 'legacy-worker@example.test', 'Worker', 'Legacy', 'legacy-worker', 'legacy-worker', false, false, true, true);
        INSERT INTO public."Profiles" ("Id", "Email", "FirstName", "LastName", "Username", "UserId", "IsBanned", "IsDeleted", "Rating", "RatingCount")
        VALUES ('legacy-hirer', 'legacy-hirer@example.test', 'Hirer', 'Legacy', 'legacy-hirer', 'legacy-hirer-user', false, false, 0, 0),
               ('legacy-worker', 'legacy-worker@example.test', 'Worker', 'Legacy', 'legacy-worker', 'legacy-worker-user', false, false, 0, 0);
        INSERT INTO public."JobPostings" ("Id", "AuthorId", "Area", "Title", "Content", "Budget", "CreatedAt", "IsDeleted", "IsProcessed", "IsSafeContent", "IsTagged")
        VALUES ('legacy-posting', 'legacy-hirer', 'Remote', 'Legacy posting', 'Description', 900, now(), false, true, true, true);
        INSERT INTO public."Chats" ("Id", "HirerId", "WorkerId", "CreatedAt", "IsDeleted")
        VALUES ('legacy-chat', 'legacy-hirer', 'legacy-worker', now(), false);
        INSERT INTO public."Jobs" ("Id", "AuthorId", "WorkerId", "Area", "Title", "Description", "ActualCost", "CreatedAt", "ChatId", "Status", "IsCompleted", "IsPaid", "IsDeleted")
        VALUES ('legacy-job', 'legacy-hirer', 'legacy-worker', 'Remote', 'Legacy work', 'Description', 640, now(), 'legacy-chat', 'Accepted', false, false, false);
        INSERT INTO public."JobApplications" ("Id", "ApplicantId", "JobPostingId", "OfferedCost", "JobId", "CreatedAt", "IsDeleted")
        VALUES ('legacy-hired', 'legacy-worker', 'legacy-posting', 640, 'legacy-job', now(), false),
               ('legacy-pending', 'legacy-worker', 'legacy-posting', 675, null, now(), false);
        """);

    private static async Task VerifyRejectionDdlAsync(ExpertBridgeDbContext db, NpgsqlConnection dba, IMigrator migrator, string ownerConnection)
    {
        var assembly = db.GetService<IMigrationsAssembly>();
        var generator = db.GetService<IMigrationsSqlGenerator>();
        var add = assembly.CreateMigration(assembly.Migrations[RejectionAdded], db.Database.ProviderName!);
        var addCommands = generator.Generate(add.UpOperations);
        addCommands.ShouldAllBe(c => !c.TransactionSuppressed);
        // `ef migrations script` concatenates commands, so raw SQL needs its own terminator.
        addCommands.ShouldAllBe(c => c.CommandText.TrimEnd().EndsWith(';'));
        addCommands[0].CommandText.ShouldContain("SET LOCAL lock_timeout = '5s'");
        addCommands[1].CommandText.ShouldContain("ADD \"RejectedAt\" timestamp with time zone");
        addCommands[1].CommandText.ShouldNotContain("DEFAULT");
        addCommands[2].CommandText.ShouldContain("NOT VALID");
        var validate = assembly.CreateMigration(assembly.Migrations[RejectionValidated], db.Database.ProviderName!);
        var validateCommand = Assert.Single(generator.Generate(validate.UpOperations));
        validateCommand.TransactionSuppressed.ShouldBeTrue();
        validateCommand.CommandText.TrimEnd().ShouldEndWith(";");
        validateCommand.CommandText.ShouldContain("set_config('lock_timeout', '5s', true)");
        validateCommand.CommandText.ShouldContain("and convalidated", Case.Insensitive);
        validateCommand.CommandText.ShouldContain("VALIDATE CONSTRAINT");

        await migrator.MigrateAsync(Current);
        await using (var held = await dba.BeginTransactionAsync())
        {
            await ExecuteAsync(dba, """LOCK TABLE public."JobApplications" IN ACCESS SHARE MODE""");
            var timedOut = await Assert.ThrowsAsync<InvalidOperationException>(() => migrator.MigrateAsync(RejectionAdded));
            timedOut.InnerException.ShouldBeOfType<PostgresException>().SqlState.ShouldBe(PostgresErrorCodes.LockNotAvailable);
            await held.RollbackAsync();
        }
        (await db.Database.GetAppliedMigrationsAsync()).ShouldNotContain(RejectionAdded);
        await migrator.MigrateAsync(RejectionAdded);
        (await ScalarAsync(dba, """
            SELECT convalidated FROM pg_constraint WHERE conrelid = 'public."JobApplications"'::regclass
                AND conname = 'CK_JobApplications_RejectionRequiresNoJob'
            """)).ShouldBe(false);
        // NOT VALID still enforces the invariant for all new writes.
        var check = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(dba, """
            UPDATE public."JobApplications" SET "RejectedAt" = now() WHERE "Id" = 'legacy-hired'
            """));
        check.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);

        // Validation must not wait indefinitely behind a conflicting lock; the operator retries after clearing blockers.
        await using (var held = await dba.BeginTransactionAsync())
        {
            await ExecuteAsync(dba, """LOCK TABLE public."JobApplications" IN SHARE UPDATE EXCLUSIVE MODE""");
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var timedOut = await Assert.ThrowsAsync<InvalidOperationException>(
                () => migrator.MigrateAsync(RejectionValidated, deadline.Token));
            timedOut.InnerException.ShouldBeOfType<PostgresException>().SqlState.ShouldBe(PostgresErrorCodes.LockNotAvailable);
            await held.RollbackAsync();
        }
        (await db.Database.GetAppliedMigrationsAsync()).ShouldNotContain(RejectionValidated);
        (await ScalarAsync(dba, """
            SELECT convalidated FROM pg_constraint WHERE conrelid = 'public."JobApplications"'::regclass
                AND conname = 'CK_JobApplications_RejectionRequiresNoJob'
            """)).ShouldBe(false);

        // Simulate validation committing before EF could record it. The published migrator must resume safely.
        await using var owner = new NpgsqlConnection(ownerConnection);
        await owner.OpenAsync();
        await using var writing = await dba.BeginTransactionAsync();
        await ExecuteAsync(dba, """UPDATE public."JobApplications" SET "OfferedCost" = 675 WHERE "Id" = 'legacy-pending'""");
        await ExecuteAsync(owner, validateCommand.CommandText);
        (await db.Database.GetAppliedMigrationsAsync()).ShouldNotContain(RejectionValidated);
        await writing.RollbackAsync();
    }

    private static async Task VerifyOldHireIsRejectedAsync(NpgsqlConnection api)
    {
        await ExecuteAsync(api, """UPDATE public."JobApplications" SET "RejectedAt" = now() WHERE "Id" = 'legacy-pending'""");
        await using (var transaction = await api.BeginTransactionAsync())
        {
            await ExecuteAsync(api, """
                INSERT INTO public."Chats" ("Id", "HirerId", "WorkerId", "CreatedAt", "IsDeleted")
                VALUES ('rolled-back-chat', 'legacy-hirer', 'legacy-worker', now(), false);
                INSERT INTO public."Jobs" ("Id", "AuthorId", "WorkerId", "Area", "Title", "Description", "ActualCost", "CreatedAt", "ChatId", "Status", "IsCompleted", "IsPaid", "IsDeleted")
                VALUES ('rolled-back-job', 'legacy-hirer', 'legacy-worker', 'Remote', 'Legacy write', 'Description', 675, now(), 'rolled-back-chat', 'Accepted', false, false, false)
                """);
            var failure = await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(api, """
                UPDATE public."JobApplications" SET "JobId" = 'rolled-back-job' WHERE "Id" = 'legacy-pending' AND "JobId" IS NULL
                """));
            failure.SqlState.ShouldBe(PostgresErrorCodes.CheckViolation);
            failure.ConstraintName.ShouldBe("CK_JobApplications_RejectionRequiresNoJob");
            await transaction.RollbackAsync();
        }
        (await ScalarAsync(api, """SELECT count(*) FROM public."Jobs" WHERE "Id" = 'rolled-back-job'""")).ShouldBe(0L);
        (await ScalarAsync(api, """SELECT count(*) FROM public."Chats" WHERE "Id" = 'rolled-back-chat'""")).ShouldBe(0L);
        (await ScalarAsync(api, """
            SELECT "JobId" IS NULL AND "RejectedAt" IS NOT NULL FROM public."JobApplications" WHERE "Id" = 'legacy-pending'
            """)).ShouldBe(true);
    }

    private static async Task VerifyGrantsAsync(PostgreSqlContainer container, NpgsqlConnection dba)
    {
        using (var missingHistoryGrant = RuntimeHost(ConnectionFor(container, "receipt_worker")))
        {
            var failure = await Assert.ThrowsAsync<InvalidOperationException>(
                () => missingHistoryGrant.VerifyContentSchemaAtStartupAsync());
            failure.Message.ShouldContain("cannot read public.\"__EFMigrationsHistory\"");
        }

        var grants = await File.ReadAllTextAsync(Path.Combine(MigratorDirectory(), "content-runtime-grants.sql"));
        await ExecuteAsync(dba, """
            GRANT UPDATE ("ItemOrdinal"), REFERENCES ("BrokerMessageId") ON public."NotificationDeliveryReceipts" TO receipt_worker;
            GRANT SELECT ("ItemOrdinal") ON public."NotificationDeliveryReceipts" TO receipt_admin;
            GRANT SELECT, INSERT ON public."NotificationDeliveryReceipts" TO receipt_api;
            """);
        foreach (var (role, flag) in new[] { ("receipt_worker", "1"), ("receipt_api", "0"), ("receipt_admin", "0") })
        {
            var result = await container.ExecScriptAsync($"\\set runtime_role {role}\n"
                + $"\\set notification_receipts_worker {flag}\n" + grants);
            Assert.True(result.ExitCode == 0, result.Stderr);
            using var runtime = RuntimeHost(ConnectionFor(container, role, readOnly: true));
            await runtime.VerifyContentSchemaAtStartupAsync();
        }

        (await ScalarAsync(dba, """
            SELECT has_table_privilege('receipt_worker', 'public."NotificationDeliveryReceipts"', 'SELECT')
               AND has_table_privilege('receipt_worker', 'public."NotificationDeliveryReceipts"', 'INSERT')
            """)).ShouldBe(true);

        // Omitting the flag fails before any change instead of silently revoking the Worker's receipt access.
        var missingFlag = await container.ExecScriptAsync("\\set runtime_role receipt_worker\n" + grants);
        missingFlag.ExitCode.ShouldNotBe(0);
        missingFlag.Stderr.ShouldContain("notification_receipts_worker is required");
        (await ScalarAsync(dba, """
            SELECT has_table_privilege('receipt_worker', 'public."NotificationDeliveryReceipts"', 'SELECT')
               AND has_table_privilege('receipt_worker', 'public."NotificationDeliveryReceipts"', 'INSERT')
            """)).ShouldBe(true);
        await using var worker = new NpgsqlConnection(ConnectionFor(container, "receipt_worker"));
        await worker.OpenAsync();
        (await ScalarAsync(worker, """
            INSERT INTO public."NotificationDeliveryReceipts" ("BrokerMessageId", "ItemOrdinal")
            VALUES ('1dfc7657-917b-4ce0-b635-841e1349ced7', 0)
            ON CONFLICT ("BrokerMessageId", "ItemOrdinal") DO NOTHING RETURNING "ItemOrdinal"
            """)).ShouldBe(0);
        foreach (var sql in new[]
        {
            """UPDATE public."NotificationDeliveryReceipts" SET "ItemOrdinal" = 1""",
            """DELETE FROM public."NotificationDeliveryReceipts" WHERE false""",
            "TRUNCATE TABLE public.\"NotificationDeliveryReceipts\"",
            """ALTER TABLE public."NotificationDeliveryReceipts" ADD COLUMN forbidden integer""",
            """DELETE FROM public."__EFMigrationsHistory" WHERE false"""
        })
        {
            await DeniedAsync(worker, sql);
        }

        foreach (var role in new[] { "receipt_api", "receipt_admin" })
        {
            await using var other = new NpgsqlConnection(ConnectionFor(container, role));
            await other.OpenAsync();
            await DeniedAsync(other, """SELECT "ItemOrdinal" FROM public."NotificationDeliveryReceipts" WHERE false""");
            await DeniedAsync(other, """
                INSERT INTO public."NotificationDeliveryReceipts" VALUES ('1dfc7657-917b-4ce0-b635-841e1349ced7', 3)
                """);
        }

        await using var api = new NpgsqlConnection(ConnectionFor(container, "receipt_api"));
        await api.OpenAsync();
        await ExecuteAsync(worker, """
            INSERT INTO public."Notifications" ("Id", "RecipientId", "Message", "IsRead")
            VALUES ('worker-notice', 'old-profile', 'From broker', false)
            """);
        await ExecuteAsync(api, """
            INSERT INTO public."Notifications" ("Id", "RecipientId", "Message", "IsRead")
            VALUES ('api-notice', 'old-profile', 'Direct notice', false)
            """);
        (await ScalarAsync(api, """SELECT count(*) FROM public."Notifications" WHERE "RecipientId" = 'old-profile'""")).ShouldBe(4L);
        (await ScalarAsync(api, """
            SELECT count(*) FROM (VALUES ('public."Jobs"'), ('public."JobApplications"'), ('public."JobOffers"')) AS t(relation)
            CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE')) AS p(privilege)
            WHERE NOT has_table_privilege(current_user, t.relation, p.privilege)
            """)).ShouldBe(0L);
        await ExecuteAsync(api, """SELECT "Id" FROM public."JobPostings" WHERE "Id" = 'legacy-posting' FOR SHARE""");
        await DeniedAsync(api, """DELETE FROM public."__EFMigrationsHistory" WHERE false""");
        await VerifyOldHireIsRejectedAsync(api);

        foreach (var unsafeGrant in new[]
        {
            """GRANT SELECT ON public."NotificationDeliveryReceipts" TO PUBLIC""",
            """
            CREATE ROLE inherited_writer NOLOGIN;
            GRANT UPDATE("ItemOrdinal") ON public."NotificationDeliveryReceipts" TO inherited_writer;
            GRANT inherited_writer TO receipt_worker WITH INHERIT FALSE, SET TRUE
            """
        })
        {
            await ExecuteAsync(dba, unsafeGrant);
            var rejected = await container.ExecScriptAsync("\\set runtime_role receipt_worker\n\\set notification_receipts_worker 1\n" + grants);
            rejected.ExitCode.ShouldNotBe(0);
            rejected.Stderr.ShouldContain("Unsafe content runtime role");
            await ExecuteAsync(dba, """REVOKE ALL ON public."NotificationDeliveryReceipts" FROM PUBLIC""");
        }
    }

    private static string ConnectionFor(PostgreSqlContainer container, string role, bool readOnly = false) =>
        new NpgsqlConnectionStringBuilder(container.GetConnectionString())
        {
            Username = role, Password = DisposablePassword,
            Options = readOnly ? "-c default_transaction_read_only=on" : null
        }.ConnectionString;

    private static ExpertBridgeDbContext CreateContext(string connection) =>
        new(new DbContextOptionsBuilder<ExpertBridgeDbContext>().UseNpgsql(connection, pg => pg.UseVector()).Options);

    private static IHost RuntimeHost(string connection)
    {
        var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings
        {
            EnvironmentName = Environments.Production, DisableDefaults = true
        });
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            { ["ConnectionStrings:Postgresql"] = connection });
        builder.Services.AddDatabase(builder.Configuration);
        return builder.Build();
    }

    private static string MigratorDirectory() => Environment.GetEnvironmentVariable("EXPERTBRIDGE_TEST_PUBLISHED_CONTENT_MIGRATOR")
        ?? AppContext.BaseDirectory;

    private static async Task RunMigratorAsync(string ownerConnection)
    {
        var dotnet = Path.GetFullPath(Path.Combine(RuntimeEnvironment.GetRuntimeDirectory(), "..", "..", "..",
            OperatingSystem.IsWindows() ? "dotnet.exe" : "dotnet"));
        var launch = new ProcessStartInfo(dotnet) { RedirectStandardOutput = true, RedirectStandardError = true };
        if (Environment.GetEnvironmentVariable("EXPERTBRIDGE_TEST_PUBLISHED_CONTENT_MIGRATOR") is null)
        {
            // The test project's web references resolve shared framework DLLs from its own runtimeconfig.
            launch.ArgumentList.Add("exec");
            launch.ArgumentList.Add("--runtimeconfig");
            launch.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "ExpertBridge.Tests.Integration.runtimeconfig.json"));
            launch.ArgumentList.Add("--depsfile");
            launch.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "ExpertBridge.Tests.Integration.deps.json"));
        }

        launch.ArgumentList.Add(Path.Combine(MigratorDirectory(), "ExpertBridge.ContentMigrator.dll"));
        launch.ArgumentList.Add("apply");
        launch.Environment["EXPERTBRIDGE_CONTENT_MIGRATOR_CONNECTION"] = ownerConnection;
        using var migrator = Process.Start(launch)!;
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(2));
        var output = migrator.StandardOutput.ReadToEndAsync(deadline.Token);
        var error = migrator.StandardError.ReadToEndAsync(deadline.Token);
        try
        {
            await migrator.WaitForExitAsync(deadline.Token);
            Assert.True(migrator.ExitCode == 0, await error);
            (await output).ShouldContain("Content schema is current:");
        }
        finally
        {
            if (!migrator.HasExited)
            {
                migrator.Kill();
            }
        }
    }

    [SuppressMessage("Security", "CA2100", Justification = "SQL is static test-fixture data executed only in disposable PostgreSQL.")]
    private static async Task ExecuteAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync();
    }

    [SuppressMessage("Security", "CA2100", Justification = "SQL is static test-fixture data executed only in disposable PostgreSQL.")]
    private static async Task<object?> ScalarAsync(NpgsqlConnection connection, string sql)
    {
        await using var command = new NpgsqlCommand(sql, connection);
        return await command.ExecuteScalarAsync();
    }

    private static async Task DeniedAsync(NpgsqlConnection connection, string sql) =>
        (await Assert.ThrowsAsync<PostgresException>(() => ExecuteAsync(connection, sql))).SqlState
        .ShouldBe(PostgresErrorCodes.InsufficientPrivilege);
}

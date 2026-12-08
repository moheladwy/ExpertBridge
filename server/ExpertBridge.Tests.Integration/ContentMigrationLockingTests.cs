// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Tests.Integration;

/// <summary>The deletion-audit DDL on the populated Posts/Comments tables avoids long blocking locks.</summary>
[Collection(PostgresTestGroup.Name)]
public sealed class ContentMigrationLockingTests(PostgresFixture database)
{
    private static readonly string[] Constraints =
    [
        "CK_Posts_DeletionAuditState", "CK_Comments_DeletionAuditState",
        "FK_Posts_ContentDeletionAuditEvents_CurrentDeletionEventId",
        "FK_Comments_ContentDeletionAuditEvents_CurrentDeletionEventId"
    ];

    private static readonly string[] Indexes =
    [
        "IX_Posts_CurrentDeletionEventId", "IX_Posts_DeletedBy_DeletedAt",
        "IX_Comments_CurrentDeletionEventId", "IX_Comments_DeletedBy_DeletedAt"
    ];

    [Fact]
    public void DeletionAuditMigrationsAddConstraintsNotValidAndBuildIndexesConcurrently()
    {
        using var db = database.CreateContext();
        var assembly = db.GetService<IMigrationsAssembly>();
        var generator = db.GetService<IMigrationsSqlGenerator>();
        var commands = assembly.Migrations.Keys
            .Where(id => string.CompareOrdinal(id, "20261207102951_AddContentDeletionAudit") >= 0)
            .SelectMany(id => generator.Generate(
                assembly.CreateMigration(assembly.Migrations[id], db.Database.ProviderName!).UpOperations, db.Model))
            .ToList();

        var contentDdl = commands.Where(c => Regex.IsMatch(c.CommandText, "ON \"(Posts|Comments)\"|ALTER TABLE \"(Posts|Comments)\"")).ToList();
        var indexBuilds = contentDdl.Where(c => Regex.IsMatch(c.CommandText, @"CREATE (UNIQUE )?INDEX")).ToList();
        indexBuilds.ShouldNotBeEmpty();
        indexBuilds.ShouldAllBe(c => c.TransactionSuppressed && c.CommandText.Contains("CONCURRENTLY IF NOT EXISTS"));
        var constraintAdds = contentDdl.Where(c => Regex.IsMatch(c.CommandText, @"ADD CONSTRAINT ""(CK|FK)_")).ToList();
        constraintAdds.Count.ShouldBe(Constraints.Length);
        constraintAdds.ShouldAllBe(c => c.CommandText.Contains("NOT VALID"));
        foreach (var name in Constraints)
            commands.ShouldContain(c => c.TransactionSuppressed && c.CommandText.Contains($"VALIDATE CONSTRAINT \"{name}\""));
        foreach (var name in Indexes)
            indexBuilds.ShouldContain(c => c.CommandText.Contains($"\"{name}\""));
    }

    [Fact]
    public async Task ValidationMigrationResumesAfterPartialProgressAndRejectsAnInvalidIndex()
    {
        var name = $"content_resume_{Guid.NewGuid():N}";
        await using (var admin = database.CreateContext())
            await admin.Database.ExecuteSqlRawAsync($"CREATE DATABASE {name}");
        var connection = new Npgsql.NpgsqlConnectionStringBuilder(database.ConnectionString) { Database = name }.ConnectionString;
        await using var db = new ExpertBridge.Data.DatabaseContexts.ExpertBridgeDbContext(
            new DbContextOptionsBuilder<ExpertBridge.Data.DatabaseContexts.ExpertBridgeDbContext>()
                .UseNpgsql(connection, o => o.UseVector()).Options);
        var migrator = db.GetService<IMigrator>();
        await migrator.MigrateAsync("20261207102951_AddContentDeletionAudit");
        (await db.Database.SqlQuery<bool>($"""
            SELECT convalidated AS "Value" FROM pg_constraint WHERE conname = 'CK_Posts_DeletionAuditState'
            """).SingleAsync()).ShouldBeFalse();

        // Simulate a run that validated one constraint and built one index before failing, plus a failed
        // concurrent build that left an invalid index behind.
        await db.Database.ExecuteSqlRawAsync("""ALTER TABLE "Posts" VALIDATE CONSTRAINT "CK_Posts_DeletionAuditState";""");
        await db.Database.ExecuteSqlRawAsync("""CREATE INDEX "IX_Posts_CurrentDeletionEventId" ON "Posts" ("CurrentDeletionEventId");""");
        await db.Database.ExecuteSqlRawAsync("""CREATE INDEX "IX_Comments_DeletedBy_DeletedAt" ON "Comments" ("DeletedBy");""");
        await db.Database.ExecuteSqlRawAsync("""
            UPDATE pg_index SET indisvalid = false WHERE indexrelid = '"IX_Comments_DeletedBy_DeletedAt"'::regclass;
            """);

        var invalid = await Should.ThrowAsync<Npgsql.PostgresException>(() => migrator.MigrateAsync());
        invalid.MessageText.ShouldContain("drop only the invalid index");
        await db.Database.ExecuteSqlRawAsync("""DROP INDEX "IX_Comments_DeletedBy_DeletedAt";""");
        await migrator.MigrateAsync();

        (await db.Database.SqlQuery<int>($"""
            SELECT count(*)::int AS "Value" FROM pg_constraint WHERE conname = ANY ({Constraints}) AND convalidated
            """).SingleAsync()).ShouldBe(Constraints.Length);
        (await db.Database.SqlQuery<int>($"""
            SELECT count(*)::int AS "Value" FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE c.relname = ANY ({Indexes}) AND i.indisvalid
            """).SingleAsync()).ShouldBe(Indexes.Length);
        (await db.Database.GetPendingMigrationsAsync()).ShouldBeEmpty();
    }

    [Fact]
    public async Task MigratedDatabaseHasValidatedConstraintsAndValidIndexes()
    {
        await using var db = database.CreateContext();
        (await db.Database.SqlQuery<string>($"""
            SELECT conname AS "Value" FROM pg_constraint
            WHERE conname = ANY ({Constraints}) AND convalidated ORDER BY 1
            """).ToListAsync()).ShouldBe(Constraints.Order(StringComparer.Ordinal).ToList());
        (await db.Database.SqlQuery<string>($"""
            SELECT c.relname AS "Value" FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE c.relname = ANY ({Indexes}) AND i.indisvalid AND i.indisready ORDER BY 1
            """).ToListAsync()).ShouldBe(Indexes.Order(StringComparer.Ordinal).ToList());
        (await db.Database.SqlQuery<string>($"""
            SELECT pg_get_indexdef(c.oid) AS "Value" FROM pg_class c WHERE c.relname = 'IX_Posts_DeletedBy_DeletedAt'
            """).SingleAsync()).ShouldContain("WHERE \"IsDeleted\"");
    }
}

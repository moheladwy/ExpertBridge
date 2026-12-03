using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

/// <summary>Supports stable profile history paging by author and chronological sort key.</summary>
[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261203170000_AddProfileHistoryPaginationIndexes")]
public sealed class AddProfileHistoryPaginationIndexes : Migration
{
    /// <inheritdoc />
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        foreach (var table in new[] { "Posts", "Comments" })
        foreach (var column in new[] { "CreatedAt", "UpdatedAt" })
        {
            var index = $"IX_{table}_AuthorId_{column}_Id";
            // PostgreSQL cannot run concurrent index builds inside a transaction. Skip completed indexes on retry.
            migrationBuilder.Sql(
                $"""CREATE INDEX CONCURRENTLY IF NOT EXISTS "{index}" ON "{table}" ("AuthorId", "{column}" DESC, "Id");""",
                suppressTransaction: true);

            // Interrupted builds can leave an invalid index with the same name. Don't record this migration as applied.
            migrationBuilder.Sql(
                $$"""
                DO $validate_index$
                BEGIN
                    IF NOT EXISTS (
                        SELECT FROM pg_index WHERE indexrelid = to_regclass('"{{index}}"') AND indisvalid
                    ) THEN
                        RAISE EXCEPTION 'Invalid index {{index}}. Drop it concurrently and rerun the migration.';
                    END IF;
                END;
                $validate_index$;
                """);
        }
    }

    /// <inheritdoc />
    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        foreach (var table in new[] { "Posts", "Comments" })
        foreach (var column in new[] { "CreatedAt", "UpdatedAt" })
        {
            migrationBuilder.DropIndex(name: $"IX_{table}_AuthorId_{column}_Id", table: table);
        }
    }
}

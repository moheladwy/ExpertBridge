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
            migrationBuilder.CreateIndex(
                name: $"IX_{table}_AuthorId_{column}_Id",
                table: table,
                columns: ["AuthorId", column, "Id"],
                descending: [false, true, false]);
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

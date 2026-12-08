using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

/// <summary>
///     Finishes <c>AddContentDeletionAudit</c> on the populated Posts/Comments tables without long blocking locks.
/// </summary>
/// <remarks>
///     That migration adds the deletion-state checks and current-event foreign keys <c>NOT VALID</c> (enforced for new
///     writes at once). Here each is validated in its own autocommit statement (<c>SHARE UPDATE EXCLUSIVE</c>, so reads
///     and writes continue), and the deletion indexes are built <c>CONCURRENTLY</c>. Every statement is idempotent, so a
///     failed run can simply be retried; a failed concurrent build can leave an invalid index with the same name, which
///     the final check rejects (drop only that invalid index, then rerun the migrator).
/// </remarks>
[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261207102952_ValidateContentDeletionAuditState")]
public sealed class ValidateContentDeletionAuditState : Migration
{
    private static readonly (string Table, string Constraint)[] Constraints =
    [
        ("Posts", "CK_Posts_DeletionAuditState"),
        ("Comments", "CK_Comments_DeletionAuditState"),
        ("Posts", "FK_Posts_ContentDeletionAuditEvents_CurrentDeletionEventId"),
        ("Comments", "FK_Comments_ContentDeletionAuditEvents_CurrentDeletionEventId")
    ];

    private static readonly (string Table, string Index, string Definition)[] Indexes =
    [
        ("Posts", "IX_Posts_CurrentDeletionEventId", "(\"CurrentDeletionEventId\")"),
        ("Posts", "IX_Posts_DeletedBy_DeletedAt", "(\"DeletedBy\", \"DeletedAt\") WHERE \"IsDeleted\""),
        ("Comments", "IX_Comments_CurrentDeletionEventId", "(\"CurrentDeletionEventId\")"),
        ("Comments", "IX_Comments_DeletedBy_DeletedAt", "(\"DeletedBy\", \"DeletedAt\") WHERE \"IsDeleted\"")
    ];

    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        foreach (var (table, constraint) in Constraints)
        {
            migrationBuilder.Sql($$"""
                DO $$ BEGIN
                    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"{{table}}"'::regclass
                        AND conname = '{{constraint}}' AND NOT convalidated) THEN
                        ALTER TABLE "{{table}}" VALIDATE CONSTRAINT "{{constraint}}";
                    END IF;
                END $$;
                """, suppressTransaction: true);
        }

        // PostgreSQL forbids concurrent index builds inside a transaction. Keep successful indexes on retry.
        foreach (var (table, index, definition) in Indexes)
        {
            migrationBuilder.Sql($"CREATE INDEX CONCURRENTLY IF NOT EXISTS \"{index}\" ON \"{table}\" {definition};",
                suppressTransaction: true);
        }

        migrationBuilder.Sql($$"""
            DO $$ BEGIN
                IF (SELECT count(*) FROM pg_index WHERE indexrelid IN ({{string.Join(", ",
                    Indexes.Select(i => $"'\"{i.Index}\"'::regclass"))}}) AND indisvalid AND indisready) <> {{Indexes.Length}} THEN
                    RAISE EXCEPTION 'A content deletion index is invalid; drop only the invalid index and rerun the content migrator';
                END IF;
            END $$;
            """, suppressTransaction: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        // Validation is not reversible on its own; dropping the constraints belongs to AddContentDeletionAudit.Down.
        foreach (var (_, index, _) in Indexes)
        {
            migrationBuilder.Sql($"DROP INDEX CONCURRENTLY IF EXISTS \"{index}\";", suppressTransaction: true);
        }
    }
}

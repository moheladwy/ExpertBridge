using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

/// <summary>Validates the application check without holding the earlier access-exclusive lock.</summary>
[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261209122000_ValidateJobApplicationRejection")]
public sealed class ValidateJobApplicationRejection : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.Sql("""
            DO $validate_rejection$
            BEGIN
                PERFORM set_config('lock_timeout', '5s', true);
                IF NOT EXISTS (
                    SELECT 1 FROM pg_constraint
                    WHERE conrelid = 'public."JobApplications"'::regclass
                      AND conname = 'CK_JobApplications_RejectionRequiresNoJob' AND convalidated
                ) THEN
                    ALTER TABLE public."JobApplications"
                    VALIDATE CONSTRAINT "CK_JobApplications_RejectionRequiresNoJob";
                END IF;
            END;
            $validate_rejection$;
            """, suppressTransaction: true);
    }

    // The preceding migration owns the constraint and removes it on rollback.
    protected override void Down(MigrationBuilder migrationBuilder) { }
}

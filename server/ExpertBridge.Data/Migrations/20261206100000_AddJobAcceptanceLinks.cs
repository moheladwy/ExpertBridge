using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

/// <summary>Persists the job produced by an accepted offer or application for safe retries.</summary>
[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261206100000_AddJobAcceptanceLinks")]
public sealed class AddJobAcceptanceLinks : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);

        // Keep the legacy backfill in its own autocommit command. It can touch many Jobs rows and must not
        // share a transaction with the schema changes below.
        migrationBuilder.Sql("""
            UPDATE "Jobs"
            SET "Status" = 'Accepted'
            WHERE "Status" = 'Offered'
                AND "StartedAt" IS NOT NULL
                AND "EndedAt" IS NULL
                AND NOT "IsCompleted"
                AND NOT "IsDeleted";
            """, suppressTransaction: true);

        // IF NOT EXISTS makes a retry safe if an earlier autocommit command completed but the migration
        // history row was not written. Adding nullable columns is a short metadata-only schema change.
        migrationBuilder.Sql("""
            ALTER TABLE "JobApplications" ADD COLUMN IF NOT EXISTS "JobId" character varying(450);
            ALTER TABLE "JobOffers" ADD COLUMN IF NOT EXISTS "JobId" character varying(450);
            """, suppressTransaction: true);

        // PostgreSQL forbids concurrent index builds inside a transaction. Keep successful indexes on retry.
        migrationBuilder.Sql(
            "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \"IX_JobApplications_JobId\" ON \"JobApplications\" (\"JobId\");",
            suppressTransaction: true);
        migrationBuilder.Sql(
            "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS \"IX_JobOffers_JobId\" ON \"JobOffers\" (\"JobId\");",
            suppressTransaction: true);
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF (SELECT count(*) FROM pg_index
                    WHERE indexrelid IN ('"IX_JobApplications_JobId"'::regclass, '"IX_JobOffers_JobId"'::regclass)
                        AND indisvalid AND indisunique) <> 2 THEN
                    RAISE EXCEPTION 'A job acceptance index is invalid; see JobAcceptanceLinksRollout.md before retrying';
                END IF;
            END $$;
            """, suppressTransaction: true);

        // Add constraints without scanning existing rows while taking the stronger validation lock.
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobApplications"'::regclass AND conname = 'FK_JobApplications_Jobs_JobId') THEN
                    ALTER TABLE "JobApplications" ADD CONSTRAINT "FK_JobApplications_Jobs_JobId"
                        FOREIGN KEY ("JobId") REFERENCES "Jobs" ("Id") ON DELETE RESTRICT NOT VALID;
                END IF;
            END $$;
            """, suppressTransaction: true);
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobOffers"'::regclass AND conname = 'FK_JobOffers_Jobs_JobId') THEN
                    ALTER TABLE "JobOffers" ADD CONSTRAINT "FK_JobOffers_Jobs_JobId"
                        FOREIGN KEY ("JobId") REFERENCES "Jobs" ("Id") ON DELETE RESTRICT NOT VALID;
                END IF;
            END $$;
            """, suppressTransaction: true);

        // Validate independently after the concurrent index builds and NOT VALID constraint additions.
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobApplications"'::regclass AND conname = 'FK_JobApplications_Jobs_JobId' AND NOT convalidated) THEN
                    ALTER TABLE "JobApplications" VALIDATE CONSTRAINT "FK_JobApplications_Jobs_JobId";
                END IF;
            END $$;
            """, suppressTransaction: true);
        migrationBuilder.Sql("""
            DO $$ BEGIN
                IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = '"JobOffers"'::regclass AND conname = 'FK_JobOffers_Jobs_JobId' AND NOT convalidated) THEN
                    ALTER TABLE "JobOffers" VALIDATE CONSTRAINT "FK_JobOffers_Jobs_JobId";
                END IF;
            END $$;
            """, suppressTransaction: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);

        // Do not revert job statuses: the legacy defaults were incorrect and jobs may have progressed since Up.
        migrationBuilder.DropForeignKey(name: "FK_JobApplications_Jobs_JobId", table: "JobApplications");
        migrationBuilder.DropForeignKey(name: "FK_JobOffers_Jobs_JobId", table: "JobOffers");
        migrationBuilder.DropIndex(name: "IX_JobApplications_JobId", table: "JobApplications");
        migrationBuilder.DropIndex(name: "IX_JobOffers_JobId", table: "JobOffers");
        migrationBuilder.DropColumn(name: "JobId", table: "JobApplications");
        migrationBuilder.DropColumn(name: "JobId", table: "JobOffers");
    }
}

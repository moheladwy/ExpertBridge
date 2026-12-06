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

        // The previous acceptance paths set StartedAt but left the status at its default, Offered.
        // Normalize these contracts without guessing a source offer/application or changing payment state.
        migrationBuilder.Sql("""
            UPDATE "Jobs"
            SET "Status" = 'Accepted'
            WHERE "Status" = 'Offered'
                AND "StartedAt" IS NOT NULL
                AND "EndedAt" IS NULL
                AND NOT "IsCompleted"
                AND NOT "IsDeleted";
            """);

        migrationBuilder.AddColumn<string>(
            name: "JobId",
            table: "JobApplications",
            type: "character varying(450)",
            maxLength: 450,
            nullable: true);

        migrationBuilder.AddColumn<string>(
            name: "JobId",
            table: "JobOffers",
            type: "character varying(450)",
            maxLength: 450,
            nullable: true);

        migrationBuilder.CreateIndex(
            name: "IX_JobApplications_JobId",
            table: "JobApplications",
            column: "JobId",
            unique: true);

        migrationBuilder.CreateIndex(
            name: "IX_JobOffers_JobId",
            table: "JobOffers",
            column: "JobId",
            unique: true);

        migrationBuilder.AddForeignKey(
            name: "FK_JobApplications_Jobs_JobId",
            table: "JobApplications",
            column: "JobId",
            principalTable: "Jobs",
            principalColumn: "Id",
            onDelete: ReferentialAction.Restrict);

        migrationBuilder.AddForeignKey(
            name: "FK_JobOffers_Jobs_JobId",
            table: "JobOffers",
            column: "JobId",
            principalTable: "Jobs",
            principalColumn: "Id",
            onDelete: ReferentialAction.Restrict);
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

using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class LinkManualAdminDeletionReports : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "LinkedModerationReportId",
                table: "ContentDeletionAuditEvents",
                type: "character varying(450)",
                maxLength: 450,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "LinkedModerationReportRevision",
                table: "ContentDeletionAuditEvents",
                type: "character varying(10)",
                maxLength: 10,
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContentDeletionAuditEvents_LinkedModerationReportId",
                table: "ContentDeletionAuditEvents",
                column: "LinkedModerationReportId",
                filter: "\"LinkedModerationReportId\" IS NOT NULL");

            migrationBuilder.AddCheckConstraint(
                name: "CK_ContentDeletionAuditEvents_ManualReport",
                table: "ContentDeletionAuditEvents",
                sql: "CASE WHEN \"Reason\" IS NOT DISTINCT FROM 'admin-report-delete' THEN\n    \"Action\" = 1 AND \"ActorType\" IS NOT DISTINCT FROM 3\n    AND \"LinkedModerationReportId\" IS NOT NULL AND length(btrim(\"LinkedModerationReportId\")) > 0\n    AND \"LinkedModerationReportRevision\" IS NOT NULL AND \"LinkedModerationReportRevision\" ~ '^[0-9]{1,10}$'\nELSE \"LinkedModerationReportId\" IS NULL AND \"LinkedModerationReportRevision\" IS NULL END");

            migrationBuilder.AddForeignKey(
                name: "FK_ContentDeletionAuditEvents_LinkedModerationReport",
                table: "ContentDeletionAuditEvents",
                column: "LinkedModerationReportId",
                principalTable: "ModerationReports",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_ContentDeletionAuditEvents_LinkedModerationReport",
                table: "ContentDeletionAuditEvents");

            migrationBuilder.DropIndex(
                name: "IX_ContentDeletionAuditEvents_LinkedModerationReportId",
                table: "ContentDeletionAuditEvents");

            migrationBuilder.DropCheckConstraint(
                name: "CK_ContentDeletionAuditEvents_ManualReport",
                table: "ContentDeletionAuditEvents");

            migrationBuilder.DropColumn(
                name: "LinkedModerationReportId",
                table: "ContentDeletionAuditEvents");

            migrationBuilder.DropColumn(
                name: "LinkedModerationReportRevision",
                table: "ContentDeletionAuditEvents");
        }
    }
}

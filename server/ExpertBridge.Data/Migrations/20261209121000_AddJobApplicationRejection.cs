using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddJobApplicationRejection : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("SET LOCAL lock_timeout = '5s';");
            migrationBuilder.AddColumn<DateTime>(
                name: "RejectedAt",
                schema: "public",
                table: "JobApplications",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.Sql("""
                ALTER TABLE public."JobApplications"
                ADD CONSTRAINT "CK_JobApplications_RejectionRequiresNoJob"
                CHECK ("RejectedAt" IS NULL OR "JobId" IS NULL) NOT VALID;
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropCheckConstraint(
                name: "CK_JobApplications_RejectionRequiresNoJob",
                table: "JobApplications");

            migrationBuilder.DropColumn(
                name: "RejectedAt",
                table: "JobApplications");
        }
    }
}

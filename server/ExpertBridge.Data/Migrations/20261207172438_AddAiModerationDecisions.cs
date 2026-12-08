using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddAiModerationDecisions : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "AiModerationDecisions",
                columns: table => new
                {
                    TargetKind = table.Column<int>(type: "integer", nullable: false),
                    TargetId = table.Column<string>(type: "text", nullable: false),
                    Generation = table.Column<long>(type: "bigint", nullable: false),
                    ReportId = table.Column<string>(type: "character varying(450)", nullable: false),
                    DeletionEventId = table.Column<Guid>(type: "uuid", nullable: true),
                    CleanFollowUpPending = table.Column<bool>(type: "boolean", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_AiModerationDecisions", x => new { x.TargetKind, x.TargetId, x.Generation });
                    table.CheckConstraint("CK_AiModerationDecisions_Shape", "\"TargetKind\" IN (1, 2) AND \"Generation\" > 0 AND\n    (\"DeletionEventId\" IS NULL OR NOT \"CleanFollowUpPending\")");
                    table.ForeignKey(
                        name: "FK_AiModerationDecisions_ContentDeletionAuditEvents_DeletionEv~",
                        column: x => x.DeletionEventId,
                        principalTable: "ContentDeletionAuditEvents",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                    table.ForeignKey(
                        name: "FK_AiModerationDecisions_ModerationReports_ReportId",
                        column: x => x.ReportId,
                        principalTable: "ModerationReports",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_AiModerationDecisions_DeletionEventId",
                table: "AiModerationDecisions",
                column: "DeletionEventId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_AiModerationDecisions_ReportId",
                table: "AiModerationDecisions",
                column: "ReportId",
                unique: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "AiModerationDecisions");
        }
    }
}

using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddModerationTransitionRecords : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ContentDeletionMediaManifests",
                columns: table => new
                {
                    DeletionEventId = table.Column<Guid>(type: "uuid", nullable: false),
                    Attachments = table.Column<string>(type: "jsonb", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContentDeletionMediaManifests", x => x.DeletionEventId);
                    table.CheckConstraint("CK_ContentDeletionMediaManifests_Attachments", "jsonb_typeof(\"Attachments\") = 'array'");
                    table.ForeignKey(
                        name: "FK_ContentDeletionMediaManifests_ContentDeletionAuditEvents_De~",
                        column: x => x.DeletionEventId,
                        principalTable: "ContentDeletionAuditEvents",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "ModerationTransitionIntents",
                columns: table => new
                {
                    AuditEventId = table.Column<Guid>(type: "uuid", nullable: false),
                    RecipientUserId = table.Column<string>(type: "text", nullable: false),
                    ObservedGeneration = table.Column<long>(type: "bigint", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ModerationTransitionIntents", x => x.AuditEventId);
                    table.CheckConstraint("CK_ModerationTransitionIntents_Shape", "\"ObservedGeneration\" > 0 AND length(btrim(\"RecipientUserId\")) > 0");
                    table.ForeignKey(
                        name: "FK_ModerationTransitionIntents_ContentDeletionAuditEvents_Audi~",
                        column: x => x.AuditEventId,
                        principalTable: "ContentDeletionAuditEvents",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ContentDeletionMediaManifests");

            migrationBuilder.DropTable(
                name: "ModerationTransitionIntents");
        }
    }
}

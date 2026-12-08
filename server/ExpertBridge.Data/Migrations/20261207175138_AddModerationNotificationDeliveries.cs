using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddModerationNotificationDeliveries : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "ModerationNotificationDeliveries",
                columns: table => new
                {
                    AuditEventId = table.Column<Guid>(type: "uuid", nullable: false),
                    RecipientUserId = table.Column<string>(type: "text", nullable: false),
                    Kind = table.Column<int>(type: "integer", nullable: false),
                    LeaseToken = table.Column<Guid>(type: "uuid", nullable: true),
                    RetryAfter = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    CompletedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ModerationNotificationDeliveries", x => new { x.AuditEventId, x.RecipientUserId, x.Kind });
                    table.CheckConstraint("CK_ModerationNotificationDeliveries_Shape", "\"Kind\" IN (1, 2) AND length(btrim(\"RecipientUserId\")) > 0 AND (\n    (\"CompletedAt\" IS NULL AND \"LeaseToken\" IS NOT NULL AND \"RetryAfter\" IS NOT NULL) OR\n    (\"CompletedAt\" IS NOT NULL AND \"LeaseToken\" IS NULL AND \"RetryAfter\" IS NULL)\n)");
                    table.ForeignKey(
                        name: "FK_ModerationNotificationDeliveries_ModerationTransitionIntent~",
                        column: x => x.AuditEventId,
                        principalTable: "ModerationTransitionIntents",
                        principalColumn: "AuditEventId",
                        onDelete: ReferentialAction.Restrict);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "ModerationNotificationDeliveries");
        }
    }
}

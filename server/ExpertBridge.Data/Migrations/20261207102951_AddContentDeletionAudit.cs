using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddContentDeletionAudit : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "CurrentDeletionEventId",
                table: "Posts",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "DeletedBy",
                table: "Posts",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DeletedByActorId",
                table: "Posts",
                type: "character varying(256)",
                maxLength: 256,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DeletionReason",
                table: "Posts",
                type: "character varying(1024)",
                maxLength: 1024,
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "CurrentDeletionEventId",
                table: "Comments",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "DeletedBy",
                table: "Comments",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DeletedByActorId",
                table: "Comments",
                type: "character varying(256)",
                maxLength: 256,
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "DeletionReason",
                table: "Comments",
                type: "character varying(1024)",
                maxLength: 1024,
                nullable: true);

            migrationBuilder.CreateTable(
                name: "ContentDeletionAuditEvents",
                columns: table => new
                {
                    Id = table.Column<Guid>(type: "uuid", nullable: false),
                    OperationId = table.Column<Guid>(type: "uuid", nullable: false),
                    TargetKind = table.Column<int>(type: "integer", nullable: false),
                    TargetId = table.Column<string>(type: "text", nullable: false),
                    Action = table.Column<int>(type: "integer", nullable: false),
                    ActorType = table.Column<int>(type: "integer", nullable: true),
                    ActorId = table.Column<string>(type: "character varying(256)", maxLength: 256, nullable: true),
                    OccurredAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true),
                    Reason = table.Column<string>(type: "character varying(1024)", maxLength: 1024, nullable: true),
                    RestoresDeletionEventId = table.Column<Guid>(type: "uuid", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_ContentDeletionAuditEvents", x => x.Id);
                    table.CheckConstraint("CK_ContentDeletionAuditEvents_Shape", "\"TargetKind\" IN (1, 2) AND length(btrim(\"TargetId\")) > 0 AND\n\"Id\" <> '00000000-0000-0000-0000-000000000000' AND\n\"OperationId\" <> '00000000-0000-0000-0000-000000000000' AND\n(\n    (\"Action\" = 0 AND \"ActorType\" IS NULL AND \"ActorId\" IS NULL AND \"Reason\" IS NULL\n        AND \"RestoresDeletionEventId\" IS NULL)\n    OR (\"Action\" = 1 AND \"ActorType\" IS NOT NULL AND \"ActorType\" IN (1, 2, 3)\n        AND \"ActorId\" IS NOT NULL AND length(btrim(\"ActorId\")) > 0 AND \"OccurredAt\" IS NOT NULL\n        AND \"RestoresDeletionEventId\" IS NULL)\n    OR (\"Action\" = 2 AND \"ActorType\" IS NOT NULL AND \"ActorType\" = 3 AND \"ActorId\" IS NOT NULL\n        AND length(btrim(\"ActorId\")) > 0 AND \"OccurredAt\" IS NOT NULL AND \"RestoresDeletionEventId\" IS NOT NULL)\n)");
                    table.ForeignKey(
                        name: "FK_ContentDeletionAuditEvents_ContentDeletionAuditEvents_Resto~",
                        column: x => x.RestoresDeletionEventId,
                        principalTable: "ContentDeletionAuditEvents",
                        principalColumn: "Id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "IX_Posts_CurrentDeletionEventId",
                table: "Posts",
                column: "CurrentDeletionEventId");

            migrationBuilder.CreateIndex(
                name: "IX_Posts_DeletedBy_DeletedAt",
                table: "Posts",
                columns: new[] { "DeletedBy", "DeletedAt" },
                filter: "\"IsDeleted\"");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Posts_DeletionAuditState",
                table: "Posts",
                sql: "(\"CurrentDeletionEventId\" IS NULL AND \"DeletedBy\" IS NULL AND \"DeletedByActorId\" IS NULL\n    AND \"DeletionReason\" IS NULL)\nOR (\"IsDeleted\" AND \"CurrentDeletionEventId\" IS NOT NULL AND \"DeletedBy\" IS NOT NULL\n    AND \"DeletedBy\" IN (1, 2, 3) AND \"DeletedByActorId\" IS NOT NULL\n    AND length(btrim(\"DeletedByActorId\")) > 0 AND \"DeletedAt\" IS NOT NULL)");

            migrationBuilder.CreateIndex(
                name: "IX_Comments_CurrentDeletionEventId",
                table: "Comments",
                column: "CurrentDeletionEventId");

            migrationBuilder.CreateIndex(
                name: "IX_Comments_DeletedBy_DeletedAt",
                table: "Comments",
                columns: new[] { "DeletedBy", "DeletedAt" },
                filter: "\"IsDeleted\"");

            migrationBuilder.AddCheckConstraint(
                name: "CK_Comments_DeletionAuditState",
                table: "Comments",
                sql: "(\"CurrentDeletionEventId\" IS NULL AND \"DeletedBy\" IS NULL AND \"DeletedByActorId\" IS NULL\n    AND \"DeletionReason\" IS NULL)\nOR (\"IsDeleted\" AND \"CurrentDeletionEventId\" IS NOT NULL AND \"DeletedBy\" IS NOT NULL\n    AND \"DeletedBy\" IN (1, 2, 3) AND \"DeletedByActorId\" IS NOT NULL\n    AND length(btrim(\"DeletedByActorId\")) > 0 AND \"DeletedAt\" IS NOT NULL)");

            migrationBuilder.CreateIndex(
                name: "IX_ContentDeletionAuditEvents_OperationId",
                table: "ContentDeletionAuditEvents",
                column: "OperationId",
                unique: true);

            migrationBuilder.CreateIndex(
                name: "IX_ContentDeletionAuditEvents_RestoresDeletionEventId",
                table: "ContentDeletionAuditEvents",
                column: "RestoresDeletionEventId",
                unique: true,
                filter: "\"RestoresDeletionEventId\" IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_ContentDeletionAuditEvents_TargetKind_TargetId_OccurredAt_Id",
                table: "ContentDeletionAuditEvents",
                columns: new[] { "TargetKind", "TargetId", "OccurredAt", "Id" });

            migrationBuilder.AddForeignKey(
                name: "FK_Comments_ContentDeletionAuditEvents_CurrentDeletionEventId",
                table: "Comments",
                column: "CurrentDeletionEventId",
                principalTable: "ContentDeletionAuditEvents",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            migrationBuilder.AddForeignKey(
                name: "FK_Posts_ContentDeletionAuditEvents_CurrentDeletionEventId",
                table: "Posts",
                column: "CurrentDeletionEventId",
                principalTable: "ContentDeletionAuditEvents",
                principalColumn: "Id",
                onDelete: ReferentialAction.Restrict);

            // An existing hide is evidence of state, not evidence of an actor. A missing time remains unknown.
            migrationBuilder.Sql("""
                INSERT INTO "ContentDeletionAuditEvents" ("Id", "OperationId", "TargetKind", "TargetId", "Action", "OccurredAt")
                SELECT gen_random_uuid(), gen_random_uuid(), 1, "Id", 0, "DeletedAt" FROM "Posts" WHERE "IsDeleted"
                UNION ALL
                SELECT gen_random_uuid(), gen_random_uuid(), 2, "Id", 0, "DeletedAt" FROM "Comments" WHERE "IsDeleted";

                UPDATE "Posts" SET "DeletedAt" = NULL WHERE NOT "IsDeleted" AND "DeletedAt" IS NOT NULL;
                UPDATE "Comments" SET "DeletedAt" = NULL WHERE NOT "IsDeleted" AND "DeletedAt" IS NOT NULL;

                CREATE FUNCTION reject_content_deletion_audit_mutation() RETURNS trigger
                LANGUAGE plpgsql SET search_path = pg_catalog AS $$
                BEGIN
                    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Content deletion audit history is append-only';
                END;
                $$;
                CREATE TRIGGER content_deletion_audit_append_only
                    BEFORE UPDATE OR DELETE OR TRUNCATE ON "ContentDeletionAuditEvents"
                    FOR EACH STATEMENT EXECUTE FUNCTION reject_content_deletion_audit_mutation();

                CREATE FUNCTION validate_content_restore_audit_link() RETURNS trigger
                LANGUAGE plpgsql SET search_path = pg_catalog AS $$
                DECLARE valid_link boolean;
                BEGIN
                    IF NEW."RestoresDeletionEventId" IS NULL THEN
                        RETURN NEW;
                    END IF;
                    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I."ContentDeletionAuditEvents"
                        WHERE "Id" = $1 AND "Action" = 1 AND "ActorType" IN (2, 3)
                        AND "TargetKind" = $2 AND "TargetId" = $3)', TG_TABLE_SCHEMA)
                        INTO valid_link USING NEW."RestoresDeletionEventId", NEW."TargetKind", NEW."TargetId";
                    IF NOT valid_link THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Restore must reference an eligible deletion for the same target';
                    END IF;
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER content_restore_audit_link
                    BEFORE INSERT ON "ContentDeletionAuditEvents"
                    FOR EACH ROW EXECUTE FUNCTION validate_content_restore_audit_link();

                CREATE FUNCTION validate_current_content_deletion_audit_link() RETURNS trigger
                LANGUAGE plpgsql SET search_path = pg_catalog AS $$
                DECLARE valid_link boolean;
                BEGIN
                    IF NEW."CurrentDeletionEventId" IS NULL THEN
                        RETURN NEW;
                    END IF;
                    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I."ContentDeletionAuditEvents"
                        WHERE "Id" = $1 AND "Action" = 1 AND "TargetKind" = $2 AND "TargetId" = $3
                        AND "ActorType" = $4 AND "ActorId" = $5 AND "OccurredAt" = $6
                        AND "Reason" IS NOT DISTINCT FROM $7)', TG_TABLE_SCHEMA)
                        INTO valid_link USING NEW."CurrentDeletionEventId", TG_ARGV[0]::integer, NEW."Id",
                            NEW."DeletedBy", NEW."DeletedByActorId", NEW."DeletedAt", NEW."DeletionReason";
                    IF NOT valid_link THEN
                        RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'Current deletion metadata must match its audit event';
                    END IF;
                    RETURN NEW;
                END;
                $$;
                CREATE TRIGGER post_current_deletion_audit_link
                    BEFORE INSERT OR UPDATE OF "Id", "CurrentDeletionEventId", "DeletedBy", "DeletedByActorId", "DeletedAt", "DeletionReason"
                    ON "Posts" FOR EACH ROW EXECUTE FUNCTION validate_current_content_deletion_audit_link('1');
                CREATE TRIGGER comment_current_deletion_audit_link
                    BEFORE INSERT OR UPDATE OF "Id", "CurrentDeletionEventId", "DeletedBy", "DeletedByActorId", "DeletedAt", "DeletionReason"
                    ON "Comments" FOR EACH ROW EXECUTE FUNCTION validate_current_content_deletion_audit_link('2');
                """);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql("""
                DROP TRIGGER comment_current_deletion_audit_link ON "Comments";
                DROP TRIGGER post_current_deletion_audit_link ON "Posts";
                DROP TRIGGER content_restore_audit_link ON "ContentDeletionAuditEvents";
                DROP TRIGGER content_deletion_audit_append_only ON "ContentDeletionAuditEvents";
                DROP FUNCTION validate_current_content_deletion_audit_link();
                DROP FUNCTION validate_content_restore_audit_link();
                DROP FUNCTION reject_content_deletion_audit_mutation();
                """);

            migrationBuilder.DropForeignKey(
                name: "FK_Comments_ContentDeletionAuditEvents_CurrentDeletionEventId",
                table: "Comments");

            migrationBuilder.DropForeignKey(
                name: "FK_Posts_ContentDeletionAuditEvents_CurrentDeletionEventId",
                table: "Posts");

            migrationBuilder.DropTable(
                name: "ContentDeletionAuditEvents");

            migrationBuilder.DropIndex(
                name: "IX_Posts_CurrentDeletionEventId",
                table: "Posts");

            migrationBuilder.DropIndex(
                name: "IX_Posts_DeletedBy_DeletedAt",
                table: "Posts");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Posts_DeletionAuditState",
                table: "Posts");

            migrationBuilder.DropIndex(
                name: "IX_Comments_CurrentDeletionEventId",
                table: "Comments");

            migrationBuilder.DropIndex(
                name: "IX_Comments_DeletedBy_DeletedAt",
                table: "Comments");

            migrationBuilder.DropCheckConstraint(
                name: "CK_Comments_DeletionAuditState",
                table: "Comments");

            migrationBuilder.DropColumn(
                name: "CurrentDeletionEventId",
                table: "Posts");

            migrationBuilder.DropColumn(
                name: "DeletedBy",
                table: "Posts");

            migrationBuilder.DropColumn(
                name: "DeletedByActorId",
                table: "Posts");

            migrationBuilder.DropColumn(
                name: "DeletionReason",
                table: "Posts");

            migrationBuilder.DropColumn(
                name: "CurrentDeletionEventId",
                table: "Comments");

            migrationBuilder.DropColumn(
                name: "DeletedBy",
                table: "Comments");

            migrationBuilder.DropColumn(
                name: "DeletedByActorId",
                table: "Comments");

            migrationBuilder.DropColumn(
                name: "DeletionReason",
                table: "Comments");
        }
    }
}

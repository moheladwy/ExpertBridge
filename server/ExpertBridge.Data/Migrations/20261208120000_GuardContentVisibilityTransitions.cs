using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

/// <summary>
///     Rejects Post/Comment visibility changes that bypass the audited commands, including bulk and raw SQL writes,
///     and inserts of already-hidden rows without a current deletion event.
/// </summary>
/// <remarks>
///     A row may become hidden only with a current deletion event (the existing link trigger checks that event's
///     target, action and metadata). A hidden row may become visible only by clearing a current audited deletion whose
///     restore event was inserted first in the same transaction, which is exactly how the restore command writes.
///     A legacy hide (no current event) therefore stays hidden: no restore can reference it. Other updates of a hidden
///     row, and an owner's replacement of the current deletion, are unaffected. JobPostings are out of scope.
/// </remarks>
[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261208120000_GuardContentVisibilityTransitions")]
public sealed class GuardContentVisibilityTransitions : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            CREATE FUNCTION guard_content_visibility_transition() RETURNS trigger
            LANGUAGE plpgsql SET search_path = pg_catalog AS $$
            DECLARE restored boolean;
            BEGIN
                IF TG_OP = 'INSERT' THEN
                    IF NEW."IsDeleted" AND NEW."CurrentDeletionEventId" IS NULL THEN
                        RAISE EXCEPTION USING ERRCODE = '23514',
                            MESSAGE = 'Inserting hidden content requires a current audited deletion event';
                    END IF;
                    RETURN NEW;
                END IF;
                IF NEW."IsDeleted" AND NEW."CurrentDeletionEventId" IS NULL
                    AND NOT (OLD."IsDeleted" AND OLD."CurrentDeletionEventId" IS NULL) THEN
                    RAISE EXCEPTION USING ERRCODE = '23514',
                        MESSAGE = 'Hiding content requires a current audited deletion event';
                END IF;
                IF OLD."IsDeleted" AND NOT NEW."IsDeleted" THEN
                    restored := false;
                    IF OLD."CurrentDeletionEventId" IS NOT NULL THEN
                        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I."ContentDeletionAuditEvents"
                            WHERE "RestoresDeletionEventId" = $1 AND "Action" = 2 AND "TargetKind" = $2 AND "TargetId" = $3)',
                            TG_TABLE_SCHEMA)
                            INTO restored USING OLD."CurrentDeletionEventId", TG_ARGV[0]::integer, OLD."Id";
                    END IF;
                    IF NOT restored THEN
                        RAISE EXCEPTION USING ERRCODE = '23514',
                            MESSAGE = 'Unhiding content requires an audited restore of its current deletion';
                    END IF;
                END IF;
                RETURN NEW;
            END;
            $$;

            -- Named to fire before the other row triggers (alphabetical order), so a rejected write does no other work.
            CREATE TRIGGER content_visibility_audit_guard
                BEFORE UPDATE ON "Posts" FOR EACH ROW
                WHEN (OLD."IsDeleted" IS DISTINCT FROM NEW."IsDeleted"
                    OR OLD."CurrentDeletionEventId" IS DISTINCT FROM NEW."CurrentDeletionEventId")
                EXECUTE FUNCTION guard_content_visibility_transition('1');
            CREATE TRIGGER content_visibility_audit_guard
                BEFORE UPDATE ON "Comments" FOR EACH ROW
                WHEN (OLD."IsDeleted" IS DISTINCT FROM NEW."IsDeleted"
                    OR OLD."CurrentDeletionEventId" IS DISTINCT FROM NEW."CurrentDeletionEventId")
                EXECUTE FUNCTION guard_content_visibility_transition('2');
            -- No writer creates already-hidden content; an unaudited hidden insert would be an unrestorable "legacy" hide.
            CREATE TRIGGER content_visibility_audit_insert_guard
                BEFORE INSERT ON "Posts" FOR EACH ROW
                WHEN (NEW."IsDeleted" AND NEW."CurrentDeletionEventId" IS NULL)
                EXECUTE FUNCTION guard_content_visibility_transition('1');
            CREATE TRIGGER content_visibility_audit_insert_guard
                BEFORE INSERT ON "Comments" FOR EACH ROW
                WHEN (NEW."IsDeleted" AND NEW."CurrentDeletionEventId" IS NULL)
                EXECUTE FUNCTION guard_content_visibility_transition('2');
            """);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        ArgumentNullException.ThrowIfNull(migrationBuilder);
        migrationBuilder.Sql("""
            DROP TRIGGER content_visibility_audit_insert_guard ON "Comments";
            DROP TRIGGER content_visibility_audit_insert_guard ON "Posts";
            DROP TRIGGER content_visibility_audit_guard ON "Comments";
            DROP TRIGGER content_visibility_audit_guard ON "Posts";
            DROP FUNCTION guard_content_visibility_transition();
            """);
    }
}

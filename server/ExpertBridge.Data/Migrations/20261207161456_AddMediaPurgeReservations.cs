using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ExpertBridge.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddMediaPurgeReservations : Migration
    {
        private static readonly (string Media, string Parent, string ForeignKey)[] Attachments =
        [
            ("PostMedias", "Posts", "PostId"),
            ("CommentMedias", "Comments", "CommentId"),
            ("ProfileMedias", "Profiles", "ProfileId"),
            ("ChatMedias", "Chats", "ChatId"),
            ("JobPostingMedias", "JobPostings", "JobPostingId"),
            ("ProfileExperienceMedias", "ProfileExperiences", "ProfileExperienceId")
        ];

        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "MediaPurgeReservations",
                columns: table => new
                {
                    Key = table.Column<string>(type: "text", nullable: false),
                    Bucket = table.Column<string>(type: "character varying(255)", maxLength: 255, nullable: false),
                    ReservedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: false),
                    ConfirmedAt = table.Column<DateTime>(type: "timestamp with time zone", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_MediaPurgeReservations", x => x.Key);
                });

            migrationBuilder.CreateIndex(
                name: "IX_MediaPurgeReservations_Bucket_ConfirmedAt",
                table: "MediaPurgeReservations",
                columns: new[] { "Bucket", "ConfirmedAt" });

            // A candidate source does not confer permission to purge; all references are evaluated together.
            // A non-deleted comment protects its own media even when its post, job or reply ancestor is hidden.
            var references = System.Linq.Enumerable.Select(Attachments, a => $"""
                SELECT m."Key", NOT p."IsDeleted" AS "Protected"
                  FROM "{a.Media}" m JOIN "{a.Parent}" p ON p."Id" = m."{a.ForeignKey}"
                 WHERE NOT m."IsDeleted"
                """);
            migrationBuilder.Sql($"""
                CREATE VIEW "MediaPurgeAttachmentReferences" AS
                {string.Join(" UNION ALL\n", references)}
                UNION ALL
                SELECT attachment->>'Key', true
                  FROM (
                     SELECT "CurrentDeletionEventId" FROM "Posts" WHERE "IsDeleted" AND "CurrentDeletionEventId" IS NOT NULL
                     UNION ALL
                     SELECT "CurrentDeletionEventId" FROM "Comments" WHERE "IsDeleted" AND "CurrentDeletionEventId" IS NOT NULL
                  ) current_hide
                  JOIN "ContentDeletionMediaManifests" manifest ON manifest."DeletionEventId" = current_hide."CurrentDeletionEventId"
                  CROSS JOIN LATERAL jsonb_array_elements(manifest."Attachments") attachment;

                CREATE FUNCTION lock_media_object_key(object_key text) RETURNS void
                LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
                BEGIN
                    -- The checks after the lock must see the latest committed reference/reservation.
                    IF current_setting('transaction_isolation') <> 'read committed' THEN
                        RAISE EXCEPTION 'Media key coordination requires READ COMMITTED' USING ERRCODE = '0A000';
                    END IF;
                    PERFORM pg_advisory_xact_lock(hashtextextended(object_key, 367));
                END;
                $$;

                CREATE FUNCTION assert_reusable_media_object_key(object_key text) RETURNS void
                LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
                BEGIN
                    PERFORM lock_media_object_key(object_key);
                    IF EXISTS (SELECT FROM "MediaPurgeReservations" WHERE "Key" = object_key) THEN
                        RAISE EXCEPTION 'Media object key cannot be activated or reused after purge reservation'
                            USING ERRCODE = '23514', CONSTRAINT = 'media_key_not_reserved';
                    END IF;
                END;
                $$;

                CREATE FUNCTION guard_media_object_activation() RETURNS trigger
                LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
                BEGIN
                    PERFORM assert_reusable_media_object_key(NEW."Key");
                    RETURN NEW;
                END;
                $$;

                CREATE FUNCTION guard_media_parent_reactivation() RETURNS trigger
                LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
                DECLARE object_key text;
                BEGIN
                    FOR object_key IN EXECUTE format(
                        'SELECT "Key" FROM public.%I WHERE %I = $1 AND NOT "IsDeleted" ORDER BY "Key" COLLATE "C"',
                        TG_ARGV[0], TG_ARGV[1]) USING NEW."Id"
                    LOOP
                        PERFORM assert_reusable_media_object_key(object_key);
                    END LOOP;
                    RETURN NEW;
                END;
                $$;

                CREATE TRIGGER media_key_activation BEFORE INSERT OR UPDATE ON "MediaGrants"
                    FOR EACH ROW WHEN (NOT NEW."IsDeleted") EXECUTE FUNCTION guard_media_object_activation();
                """);

            foreach (var (media, parent, foreignKey) in Attachments)
            {
                migrationBuilder.Sql($"""
                    CREATE TRIGGER media_key_activation BEFORE INSERT OR UPDATE ON "{media}"
                        FOR EACH ROW WHEN (NOT NEW."IsDeleted") EXECUTE FUNCTION guard_media_object_activation();
                    CREATE TRIGGER media_parent_reactivation BEFORE UPDATE OF "IsDeleted" ON "{parent}"
                        FOR EACH ROW WHEN (OLD."IsDeleted" AND NOT NEW."IsDeleted")
                        EXECUTE FUNCTION guard_media_parent_reactivation('{media}', '{foreignKey}');
                    """);
            }
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            foreach (var (media, parent, _) in Attachments)
            {
                migrationBuilder.Sql($"""
                    DROP TRIGGER media_key_activation ON "{media}";
                    DROP TRIGGER media_parent_reactivation ON "{parent}";
                    """);
            }
            migrationBuilder.Sql("""
                DROP TRIGGER media_key_activation ON "MediaGrants";
                DROP FUNCTION guard_media_parent_reactivation();
                DROP FUNCTION guard_media_object_activation();
                DROP FUNCTION assert_reusable_media_object_key(text);
                DROP FUNCTION lock_media_object_key(text);
                DROP VIEW "MediaPurgeAttachmentReferences";
                """);
            migrationBuilder.DropTable(
                name: "MediaPurgeReservations");
        }
    }
}

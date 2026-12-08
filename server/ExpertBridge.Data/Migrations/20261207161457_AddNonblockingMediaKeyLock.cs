using ExpertBridge.Data.DatabaseContexts;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace ExpertBridge.Data.Migrations;

[DbContext(typeof(ExpertBridgeDbContext))]
[Migration("20261207161457_AddNonblockingMediaKeyLock")]
public sealed class AddNonblockingMediaKeyLock : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE FUNCTION lock_media_object_key(object_key text, wait_for_lock boolean) RETURNS boolean
        LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
        BEGIN
            IF NOT wait_for_lock THEN
                IF current_setting('transaction_isolation') <> 'read committed' THEN
                    RAISE EXCEPTION 'Media key coordination requires READ COMMITTED' USING ERRCODE = '0A000';
                END IF;
                RETURN pg_try_advisory_xact_lock(hashtextextended(object_key, 367));
            END IF;
            PERFORM lock_media_object_key(object_key);
            RETURN true;
        END;
        $$;

        -- A row writer already holds the attachment/grant row before its BEFORE UPDATE trigger runs.
        -- Finalization holds the key before updating those rows. Fail early for a committed permanent tombstone,
        -- then repeat the check after locking if the writer might otherwise be allowed to activate the key.
        CREATE OR REPLACE FUNCTION assert_reusable_media_object_key(object_key text) RETURNS void
        LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
        BEGIN
            IF NOT EXISTS (SELECT FROM "MediaPurgeReservations" WHERE "Key" = object_key) THEN
                PERFORM lock_media_object_key(object_key);
                IF NOT EXISTS (SELECT FROM "MediaPurgeReservations" WHERE "Key" = object_key) THEN
                    RETURN;
                END IF;
            END IF;
            RAISE EXCEPTION 'Media object key cannot be activated or reused after purge reservation'
                USING ERRCODE = '23514', CONSTRAINT = 'media_key_not_reserved';
        END;
        $$;
        """);

    protected override void Down(MigrationBuilder migrationBuilder) => migrationBuilder.Sql("""
        CREATE OR REPLACE FUNCTION assert_reusable_media_object_key(object_key text) RETURNS void
        LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
        BEGIN
            PERFORM lock_media_object_key(object_key);
            IF EXISTS (SELECT FROM "MediaPurgeReservations" WHERE "Key" = object_key) THEN
                RAISE EXCEPTION 'Media object key cannot be activated or reused after purge reservation'
                    USING ERRCODE = '23514', CONSTRAINT = 'media_key_not_reserved';
            END IF;
        END;
        $$;
        DROP FUNCTION lock_media_object_key(text, boolean);
        """);
}
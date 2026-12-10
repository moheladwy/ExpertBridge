-- Run with psql as an authorized DBA in the content database after the migration.
-- Supply -v runtime_role=<actual content login>; repeat per API/Admin/Worker login.
-- Existing content DML, connection and extension provisioning remain operator-managed.
-- Always supply -v notification_receipts_worker: 1 for the login used by the notification consumer, 0 for every
-- other login. There is no default, so omitting it cannot silently revoke the Worker's receipt access.
\set ON_ERROR_STOP on
\if :{?notification_receipts_worker}
\else
    DO $$ BEGIN RAISE EXCEPTION 'notification_receipts_worker is required: pass -v notification_receipts_worker=1 for the notification Worker login or 0 for any other login'; END $$;
\endif
BEGIN;
SET LOCAL search_path = pg_catalog;

GRANT USAGE ON SCHEMA public TO :"runtime_role";
REVOKE ALL ON TABLE public."__EFMigrationsHistory", public."ContentDeletionAuditEvents" FROM :"runtime_role";
GRANT SELECT ON TABLE public."__EFMigrationsHistory" TO :"runtime_role";
GRANT SELECT, INSERT ON TABLE public."ContentDeletionAuditEvents" TO :"runtime_role";

GRANT SELECT, INSERT ON TABLE public."FirebaseIdentityBindings", public."AiModerationDecisions",
    public."ContentDeletionMediaManifests", public."ModerationTransitionIntents" TO :"runtime_role";
-- PostgreSQL requires UPDATE on at least one column for row locks (FOR SHARE / FOR UPDATE).
GRANT UPDATE ("TargetKind") ON TABLE public."AiModerationDecisions" TO :"runtime_role";
GRANT UPDATE ("DeletionEventId") ON TABLE public."ContentDeletionMediaManifests" TO :"runtime_role";
GRANT UPDATE ("AuditEventId") ON TABLE public."ModerationTransitionIntents" TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE ON TABLE public."MediaPurgeReservations", public."ModerationNotificationDeliveries",
    public."PostEnrichmentWork" TO :"runtime_role";
GRANT SELECT ON TABLE public."MediaPurgeAttachmentReferences" TO :"runtime_role";
GRANT EXECUTE ON FUNCTION public.lock_media_object_key(text), public.lock_media_object_key(text, boolean),
    public.assert_reusable_media_object_key(text), public.has_public_comment_ancestry(text, text, text)
    TO :"runtime_role";

-- RETURNING and ON CONFLICT need SELECT as well as INSERT. Strip direct table and column grants first.
SELECT :'notification_receipts_worker'::boolean AS receipt_worker \gset
REVOKE ALL ON TABLE public."NotificationDeliveryReceipts" FROM :"runtime_role";
REVOKE ALL ("BrokerMessageId", "ItemOrdinal") ON TABLE public."NotificationDeliveryReceipts" FROM :"runtime_role";
\if :receipt_worker
    GRANT SELECT, INSERT ON TABLE public."NotificationDeliveryReceipts" TO :"runtime_role";
\endif

-- PUBLIC would open this table to other logins even when applying the artifact only for a Worker login.
SELECT NOT EXISTS (
    SELECT FROM pg_catalog.pg_class c CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) acl
    WHERE c.oid = 'public."NotificationDeliveryReceipts"'::regclass AND acl.grantee = 0
    UNION ALL
    SELECT FROM pg_catalog.pg_attribute a CROSS JOIN LATERAL pg_catalog.aclexplode(a.attacl) acl
    WHERE a.attrelid = 'public."NotificationDeliveryReceipts"'::regclass AND acl.grantee = 0
) AS receipts_not_public \gset

-- Do not mask unsafe role provisioning with grants. An exception rolls back this entire script.
-- Effective privileges can come from PUBLIC, owning objects, or inherited role membership.
SELECT EXISTS (
    SELECT FROM pg_catalog.pg_roles r WHERE r.rolname = :'runtime_role'
      AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
      AND NOT pg_catalog.has_database_privilege(r.oid, current_database(), 'CREATE')
      AND NOT pg_catalog.has_schema_privilege(r.oid, 'public', 'CREATE')
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_database d WHERE d.datname = current_database()
                      AND pg_catalog.pg_has_role(r.oid, d.datdba, 'MEMBER'))
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_namespace n WHERE n.nspname = 'public'
                      AND pg_catalog.pg_has_role(r.oid, n.nspowner, 'MEMBER'))
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_class c WHERE c.relnamespace = 'public'::regnamespace
                      AND pg_catalog.pg_has_role(r.oid, c.relowner, 'MEMBER'))
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace
                      AND pg_catalog.pg_has_role(r.oid, p.proowner, 'MEMBER'))
      AND NOT pg_catalog.has_any_column_privilege(r.oid, 'public."ContentDeletionAuditEvents"', 'UPDATE, REFERENCES')
      AND NOT pg_catalog.has_table_privilege(r.oid, 'public."ContentDeletionAuditEvents"', 'DELETE, TRUNCATE, TRIGGER')
      AND NOT pg_catalog.has_any_column_privilege(r.oid, 'public."__EFMigrationsHistory"', 'INSERT, UPDATE, REFERENCES')
      AND NOT pg_catalog.has_table_privilege(r.oid, 'public."__EFMigrationsHistory"', 'DELETE, TRUNCATE, TRIGGER')
      AND :'receipts_not_public'::boolean
      -- Evaluate both inherited access and roles the login could reach with SET ROLE. MEMBER also rejects
      -- unsafe grants on memberships that currently have inheritance/SET disabled.
      AND NOT EXISTS (
          SELECT FROM pg_catalog.pg_roles access_role
          WHERE (access_role.oid = r.oid OR pg_catalog.pg_has_role(r.oid, access_role.oid, 'MEMBER'))
            AND (
                pg_catalog.has_any_column_privilege(access_role.oid, 'public."NotificationDeliveryReceipts"',
                    'UPDATE, REFERENCES, SELECT WITH GRANT OPTION, INSERT WITH GRANT OPTION')
                OR pg_catalog.has_table_privilege(access_role.oid, 'public."NotificationDeliveryReceipts"',
                    'DELETE, TRUNCATE, TRIGGER, MAINTAIN')
                OR (NOT :'receipt_worker'::boolean AND pg_catalog.has_any_column_privilege(access_role.oid,
                    'public."NotificationDeliveryReceipts"', 'SELECT, INSERT'))
            )
      )
) AS safe_content_runtime \gset
\if :safe_content_runtime
    COMMIT;
\else
    DO $$ BEGIN RAISE EXCEPTION 'Unsafe content runtime role: review ownership, membership, CREATE and audit/history/receipt privileges'; END $$;
\endif

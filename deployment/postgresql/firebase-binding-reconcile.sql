-- ExpertBridge #367: one independently approved legacy identity binding, never a backfill.
-- Run via psql -X -f with PostgreSQL 16+ psql. Values come from a restricted, reviewed
-- operator environment. Do not copy tokens or secrets into these inputs. See docs/firebase-binding-reconciliation.md.
\set ON_ERROR_STOP on
\set VERBOSITY terse
\set ECHO none
\set binding_mode ''
\set operator_login ''
\set expected_database ''
\set user_id ''
\set profile_id ''
\set firebase_project ''
\set firebase_issuer ''
\set firebase_subject ''
\set approval_id ''
\getenv binding_mode EB_BINDING_MODE
\getenv operator_login EB_BINDING_OPERATOR_LOGIN
\getenv expected_database EB_BINDING_DATABASE
\getenv user_id EB_BINDING_USER_ID
\getenv profile_id EB_BINDING_PROFILE_ID
\getenv firebase_project EB_BINDING_FIREBASE_PROJECT
\getenv firebase_issuer EB_BINDING_ISSUER
\getenv firebase_subject EB_BINDING_SUBJECT
\getenv approval_id EB_BINDING_APPROVAL_ID

BEGIN ISOLATION LEVEL SERIALIZABLE;
SET LOCAL search_path = pg_catalog, public;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE TEMP TABLE eb_binding_review (
    mode text, operator_login text, expected_database text, user_id text, profile_id text, project text,
    issuer text COLLATE "C", subject text COLLATE "C", approval_id text, result text
) ON COMMIT PRESERVE ROWS;
INSERT INTO pg_temp.eb_binding_review (mode, operator_login, expected_database, user_id, profile_id, project, issuer, subject, approval_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
\bind :binding_mode :operator_login :expected_database :user_id :profile_id :firebase_project :firebase_issuer :firebase_subject :approval_id
\g

DO $review$
DECLARE
    input pg_temp.eb_binding_review%ROWTYPE;
    account_email text;
    bound_user text;
    bound_issuer text;
    bound_subject text;
BEGIN
    SELECT * INTO STRICT input FROM pg_temp.eb_binding_review;
    IF input.mode NOT IN ('check', 'apply') OR input.operator_login = '' OR input.operator_login <> session_user
        OR input.expected_database = '' OR input.expected_database <> current_database()
        OR input.approval_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR input.approval_id = '00000000-0000-0000-0000-000000000000'
        OR input.project !~ '^[a-z][a-z0-9-]{4,28}[a-z0-9]$'
        OR input.issuer <> 'https://securetoken.google.com/' || input.project
        OR input.subject !~ '^[^[:space:][:cntrl:]]{1,128}$'
        OR length(input.user_id) NOT BETWEEN 1 AND 450 OR input.user_id ~ '[[:space:][:cntrl:]]'
        OR length(input.profile_id) NOT BETWEEN 1 AND 450 OR input.profile_id ~ '[[:space:][:cntrl:]]' THEN
        RAISE EXCEPTION 'Invalid reconciliation input, environment, approval reference, or operator login';
    END IF;

    SELECT u."Email" INTO account_email
    FROM public."Users" u JOIN public."Profiles" p ON p."UserId" = u."Id"
    WHERE u."Id" = input.user_id AND p."Id" = input.profile_id AND NOT u."IsDeleted" AND NOT p."IsDeleted"
    FOR SHARE OF u, p;
    IF NOT FOUND OR btrim(account_email) = '' THEN
        RAISE EXCEPTION 'Reviewed account/profile is not active or no longer matches';
    END IF;
    IF EXISTS (SELECT 1 FROM public."Profiles" p WHERE p."UserId" = input.user_id AND p."Id" <> input.profile_id)
        OR EXISTS (SELECT 1 FROM public."Users" u WHERE u."Id" <> input.user_id
            AND (lower(u."Email") = lower(account_email) OR u."ProviderId" COLLATE "C" = input.subject)) THEN
        RAISE EXCEPTION 'Competing account evidence (including deleted records); stop for independent review';
    END IF;

    SELECT b."Issuer", b."Subject" INTO bound_issuer, bound_subject
    FROM public."FirebaseIdentityBindings" b WHERE b."UserId" = input.user_id;
    IF FOUND AND (bound_issuer COLLATE "C" <> input.issuer OR bound_subject COLLATE "C" <> input.subject) THEN
        RAISE EXCEPTION 'Reviewed account already owns a different verified binding';
    END IF;
    SELECT b."UserId" INTO bound_user
    FROM public."FirebaseIdentityBindings" b WHERE b."Issuer" = input.issuer AND b."Subject" = input.subject;
    IF FOUND AND bound_user <> input.user_id THEN
        RAISE EXCEPTION 'Reviewed verified identity already belongs to a different account';
    END IF;
    IF bound_user = input.user_id THEN
        UPDATE pg_temp.eb_binding_review SET result = 'already_bound';
    ELSIF input.mode = 'check' THEN
        UPDATE pg_temp.eb_binding_review SET result = 'ready';
    ELSE
        -- Deliberate INSERT only. A concurrent unique/serialization conflict aborts, never overwrites.
        INSERT INTO public."FirebaseIdentityBindings" ("UserId", "Issuer", "Subject")
        VALUES (input.user_id, input.issuer, input.subject);
        UPDATE pg_temp.eb_binding_review SET result = 'bound';
    END IF;
END
$review$;
COMMIT;

-- Do not emit a successful apply receipt until a fresh statement confirms the exact binding.
SELECT r.result, r.approval_id, session_user AS operator_login
FROM pg_temp.eb_binding_review r
WHERE r.result = 'ready' OR EXISTS (
    SELECT 1 FROM public."FirebaseIdentityBindings" b
    WHERE b."UserId" = r.user_id AND b."Issuer" = r.issuer AND b."Subject" = r.subject
)
\gset receipt_
\echo :receipt_result approval=:receipt_approval_id operator=:receipt_operator_login
DROP TABLE pg_temp.eb_binding_review;

-- Rollout gate for the owner-delete verified-email fallback (OwnerDelete:AllowVerifiedEmailFallback).
-- Read-only. Returns one row; no identities or emails are returned.
--   unbound_active_users           active user + active profile without a Firebase identity binding.
--                                  These callers can delete their own posts/comments only through the fallback.
--   unbound_ambiguous_email_users  the subset whose email (case-insensitive) is shared with any other user, including
--                                  deleted users; the fallback rejects them (401) and they need reviewed reconciliation.
-- The fallback also rejects a caller whose token email differs in case from the stored email, or whose legacy
-- ProviderId is set and differs from the token subject; those depend on the token and are not counted here.
-- Turn the fallback off only when unbound_active_users is 0 (or every remaining account is knowingly accepted).
WITH active AS (
    SELECT lower(u."Email") AS email,
           EXISTS (SELECT 1 FROM "FirebaseIdentityBindings" b WHERE b."UserId" = u."Id") AS bound
    FROM "Users" u
    JOIN "Profiles" p ON p."UserId" = u."Id"
    WHERE NOT u."IsDeleted" AND NOT p."IsDeleted"
), emails AS (
    SELECT lower("Email") AS email, count(*) AS users
    FROM "Users" -- Deleted users still collide: the fallback counts them too.
    GROUP BY lower("Email")
)
SELECT
    count(*) FILTER (WHERE NOT a.bound) AS unbound_active_users,
    count(*) FILTER (WHERE NOT a.bound AND e.users > 1) AS unbound_ambiguous_email_users
FROM active a
JOIN emails e ON e.email = a.email;

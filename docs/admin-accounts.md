# Admin dashboard accounts and grants (operator procedure)

The Admin dashboard (`ExpertBridge.Admin`) uses ASP.NET Core Identity cookies, but **an Identity account is not permission**. Every dashboard page (`/`, `/dashboard/*`, `/posts`, `/comments`, `/job-posts`, `/post-tags`, `/user-profiles`, moderation and deleted-content pages) and every `/api/admin/*` route requires the operator-provisioned grant in `AdminModeration:ApprovedAdminIds`. Only the `/Account/*` pages and `/Error` are anonymous.

- A signed-in account without the grant is redirected to `/Account/AccessDenied` (HTTP pages) or gets `403` (`/api/admin/*`).
- The grant is checked per request and, in the interactive circuit, again at the service boundary for sensitive actions (tag edit/delete, user-profile reads and paging, restore, report actions). It requires the account ID in the configured list, the current security stamp, an unexpired cookie, and a confirmed, non-locked account.
- Admin has **no email sender** (`IdentityNoOpEmailSender`). Confirmation and password-reset emails are never sent, and `/Account/RegisterConfirmation` never shows a confirmation link. Only an operator can confirm an account.
- Self-service registration is **off**: `/Account/Register` shows "registration disabled, ask an operator", creates no account, and the login page has no register link. It is enabled only when `AdminIdentity:AllowSelfRegistration` (`AdminIdentity__AllowSelfRegistration`) is explicitly `true`. Even then, a new account is unconfirmed and has no grant.

## Create an Admin account

Use a short, controlled window on one Admin instance that is reachable only by the operator (VPN, SSH tunnel or an ingress allow-list). Do not enable registration on the public ingress.

1. Set `AdminIdentity__AllowSelfRegistration=true` on that instance and restart it.
2. The new administrator registers at `/Account/Register` with their own email and password.
3. Set `AdminIdentity__AllowSelfRegistration` back to `false` (or remove it) and restart. Verify that `/Account/Register` shows "registration disabled".
4. Verify the person and email out of band, then confirm the account in the **Admin Identity database** (`ConnectionStrings:AdminDb`, not the content database). Use the `Id` that is returned:

   ```sql
   UPDATE "AspNetUsers"
   SET "EmailConfirmed" = true
   WHERE "NormalizedEmail" = upper('<verified email>') AND NOT "EmailConfirmed"
   RETURNING "Id", "Email";
   ```

   Exactly one row should be returned. If none or more than one row is returned, stop and investigate.

## Grant dashboard access

Add the Identity account **ID** (never the email) to the next free index of the authoritative configuration on every Admin instance, then restart (environment variables are read at startup):

```text
AdminModeration__ApprovedAdminIds__0=<account id>
AdminModeration__ApprovedAdminIds__1=<another account id>
```

Sign in at `/Account/Login` and check that `/posts` opens. An account without the grant gets "Access denied".

## Revoke access

1. Remove the ID from `AdminModeration:ApprovedAdminIds` on every instance and restart. Open circuits lose access on their next guarded action; data already shown in a browser cannot be recalled.
2. To end the sign-in immediately, change the account's security stamp or lock it in the Admin Identity database:

   ```sql
   UPDATE "AspNetUsers"
   SET "SecurityStamp" = gen_random_uuid()::text, "LockoutEnabled" = true, "LockoutEnd" = '9999-12-31T00:00:00Z'
   WHERE "Id" = '<account id>';
   ```

## Password reset

There is no email-based reset. Either the administrator changes their password while signed in (`/Account/Manage/ChangePassword`), or the operator deletes the account from the Admin Identity database and repeats [Create an Admin account](#create-an-admin-account). After that, the operator grants the **new** ID and removes the old one.

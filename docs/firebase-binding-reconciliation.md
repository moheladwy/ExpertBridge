# Reconcile a legacy Firebase account for audited owner deletion

Use this process only for an existing ExpertBridge account with no trusted Firebase binding. New accounts are provisioned by the API. Do not run a bulk backfill. The transition is deliberately irreversible in the normal workflow: a bad binding could give the wrong account permission to delete somebody else's content.

## Independent approval first

1. Verify the canonical issuer and subject through approved Firebase project tooling. Independently establish that this identity owns the specific ExpertBridge `User.Id` and current `Profile.Id` using trusted historical linkage or an approved account recovery/re-link. A current token, matching email, or existing `ProviderId` alone is not ownership evidence. Do not copy tokens or raw evidence into change logs.
2. Have a separate reviewer approve the exact tuple (environment, Firebase project, issuer, subject, application user ID, current profile ID). Record it and the evidence reference in the restricted change system. Assign a nonzero lowercase UUID as the opaque approval ID. The SQL artifact syntactically checks this ID; it cannot establish that a real approval or verified evidence exists. Use controlled operator access and require the reviewer to approve the exact inputs before the operator runs it.
3. Confirm the trusted TLS-verified PostgreSQL service, actual database, schema migration `20261207110744_AddFirebaseIdentityBindings` or later, and existing immutability and uniqueness guards. Quiesce legacy provisioning, profile/account-ownership changes and other reconciliation sessions for the run; database isolation and constraints supplement that operational step. Never grant the job's runtime role additional rights, nor run this as a superuser or the web application. Use a short-lived named operator login with `CONNECT` and `TEMPORARY` on the intended database, schema `USAGE`, `SELECT` on `Users`, `Profiles`, and `FirebaseIdentityBindings`, column-level `UPDATE ("Id")` on `Users` and `Profiles` (needed for `FOR SHARE`; the script never updates those tables), and `INSERT` on `FirebaseIdentityBindings`. Revoke the temporary privileges after verification. Require review of effective permissions and configure the operator session/server not to log bind parameter values or raw error details.

## Check and apply one approved tuple

Load the approved inputs into the operator job environment from the restricted review system; do not put them in command arguments, a shell history, a PR, or a chat:

- `EB_BINDING_OPERATOR_LOGIN`, `EB_BINDING_DATABASE`: exact expected database login and database name. These check the session; they do not prove the host, so verify the TLS service separately.
- `EB_BINDING_FIREBASE_PROJECT`, `EB_BINDING_ISSUER`, `EB_BINDING_SUBJECT`: exact reviewed project and Firebase issuer/subject from evidence.
- `EB_BINDING_USER_ID`, `EB_BINDING_PROFILE_ID`: exact reviewed application IDs.
- `EB_BINDING_APPROVAL_ID`: the opaque review UUID, not a raw evidence value or credential.

From the repository, using `psql` 16 or newer and the site's restricted libpq service credentials:

```sh
export PGSERVICE='<reviewed-content-operator-service>'
EB_BINDING_MODE=check psql -X -q -f deployment/postgresql/firebase-binding-reconcile.sql
```

`ready` means the checked database rows form one unambiguous active account/profile and no conflicting binding was found. It does not create a binding or verify Firebase ownership. `already_bound` means the exact reviewed pair is already present. A conflict, missing input, timeout, or wrong environment is a stop condition; do not change the inputs just to make the check pass.

After the operator and reviewer confirm the check and approved tuple, apply the same tuple:

```sh
EB_BINDING_MODE=apply psql -X -q -f deployment/postgresql/firebase-binding-reconcile.sql
```

The script inserts the binding only if eligible, within one serializable transaction, and reads back the exact row after commit. It never rewrites an existing binding, changes user/account data, or discloses the subject in its receipt. Retain the `bound` or `already_bound` receipt and named database login in the restricted change record. If connection outcome is ambiguous, run `check` again with the same approved tuple and record the verified state; don't issue a new approval for a different identity. A failed or unresolved binding stays closed for audited DELETE. Correcting a bad binding or replacing a recovered Firebase account needs a separate reviewed process; never disable the immutable-binding guards as a shortcut.

The local harness uses disposable PostgreSQL 18 with synthetic account, identity, and approval data. It does not verify production grants, real ownership evidence, Firebase, or any live record:

```sh
python3 deployment/postgresql/test-firebase-binding-reconcile.py -v
```

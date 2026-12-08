#!/usr/bin/env python3
"""Exercise the operator psql artifact on isolated PostgreSQL 18 (Docker; no published ports)."""

import os
from pathlib import Path
import subprocess  # nosec B404 - test harness runs fixed docker/psql argument lists, never a shell
import time
import unittest
import uuid

ROOT = Path(__file__).resolve().parent
SCRIPT = ROOT / "firebase-binding-reconcile.sql"
PROJECT = "https://securetoken.google.com/example-project"
APPROVAL = "684b0810-597a-4439-a05f-b9653f97e0c3"


class OperatorReconciliationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.container = "expertbridge-reconcile-" + uuid.uuid4().hex[:12]
        subprocess.run([  # nosec B603 - fixed argument list, no shell
            "docker", "run", "--rm", "--detach", "--network", "none", "--name", cls.container,
            "-e", "POSTGRES_PASSWORD=fixture-only", "--health-cmd", "pg_isready -h 127.0.0.1 -U postgres",
            "--health-interval", "1s", "--health-retries", "30", "pgvector/pgvector:pg18"
        ], check=True, capture_output=True)
        cls.addClassCleanup(subprocess.run, ["docker", "rm", "-f", cls.container], capture_output=True)
        for _ in range(60):
            status = subprocess.check_output(  # nosec B603 - fixed argument list, no shell
                ["docker", "inspect", "-f", "{{.State.Health.Status}}", cls.container], text=True)
            if status.strip() == "healthy":
                break
            time.sleep(0.5)
        else:
            raise RuntimeError("Disposable PostgreSQL did not become ready")
        cls.psql("""
            CREATE ROLE eb_reconcile LOGIN;
            CREATE TABLE "Users" ("Id" varchar(450) PRIMARY KEY, "Email" text NOT NULL,
                "ProviderId" text NOT NULL, "IsDeleted" boolean NOT NULL DEFAULT false);
            CREATE TABLE "Profiles" ("Id" varchar(450) PRIMARY KEY,
                "UserId" varchar(450) NOT NULL UNIQUE REFERENCES "Users", "IsDeleted" boolean NOT NULL DEFAULT false);
            CREATE TABLE "FirebaseIdentityBindings" ("UserId" varchar(450) PRIMARY KEY REFERENCES "Users",
                "Issuer" varchar(256) COLLATE "C" NOT NULL, "Subject" varchar(128) COLLATE "C" NOT NULL,
                UNIQUE ("Issuer", "Subject"));
            GRANT SELECT ON "Users", "Profiles", "FirebaseIdentityBindings" TO eb_reconcile;
            GRANT UPDATE ("Id") ON "Users", "Profiles" TO eb_reconcile;
            GRANT INSERT ON "FirebaseIdentityBindings" TO eb_reconcile;
            INSERT INTO "Users" ("Id", "Email", "ProviderId") VALUES
              ('alpha', 'alpha@example.test', 'untrusted-alpha'),
              ('beta', 'beta@example.test', 'untrusted-beta'),
              ('gamma', 'gamma@example.test', 'untrusted-gamma'),
              ('shadow', 'GAMMA@example.test', 'contested-subject'),
              ('delta', 'delta@example.test', 'untrusted-delta');
            UPDATE "Users" SET "IsDeleted" = true WHERE "Id" = 'shadow';
            INSERT INTO "Profiles" ("Id", "UserId", "IsDeleted") VALUES
              ('p-alpha','alpha',false), ('p-beta','beta',false), ('p-gamma','gamma',false), ('p-delta','delta',true);
        """)

    @classmethod
    def psql(cls, sql, *, user="postgres", values=None, check=True):
        env = dict(os.environ, **(values or {}))
        env_args = [arg for key in values or {} for arg in ("--env", key)]
        return subprocess.run([  # nosec B603 - fixed argument list; SQL is sent on stdin
            "docker", "exec", "-i", *env_args, cls.container, "psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1",
            "-U", user, "-d", "postgres"
        ], input=sql, text=True, capture_output=True, check=check, env=env)

    def invoke(self, *, mode="apply", user="alpha", profile="p-alpha", subject="verified-alpha", **override):
        self.assertTrue(SCRIPT.is_file(), "The reviewed operator command artifact is missing")
        values = dict(EB_BINDING_MODE=mode, EB_BINDING_OPERATOR_LOGIN="eb_reconcile", EB_BINDING_DATABASE="postgres",
                      EB_BINDING_USER_ID=user, EB_BINDING_PROFILE_ID=profile,
                      EB_BINDING_FIREBASE_PROJECT="example-project",
                      EB_BINDING_ISSUER=PROJECT, EB_BINDING_SUBJECT=subject, EB_BINDING_APPROVAL_ID=APPROVAL)
        values.update(override)
        return self.psql(SCRIPT.read_text(), user="eb_reconcile", values=values, check=False)

    def test_check_is_read_only_and_exact_replay_does_not_replace_binding(self):
        check = self.invoke(mode="check")
        self.assertEqual(check.returncode, 0, check.stderr)
        self.assertIn("ready", check.stdout)
        self.assertEqual(self.psql('SELECT count(*) FROM "FirebaseIdentityBindings" WHERE "UserId" = \'alpha\';').stdout.strip(), "0")
        applied = self.invoke()
        self.assertEqual(applied.returncode, 0, applied.stderr)
        self.assertIn("bound", applied.stdout)
        self.assertIn(APPROVAL, applied.stdout)
        self.assertIn("eb_reconcile", applied.stdout)
        self.assertNotIn("verified-alpha", applied.stdout)
        replay = self.invoke()
        self.assertEqual(replay.returncode, 0, replay.stderr)
        self.assertIn("already_bound", replay.stdout)
        new_subject = self.invoke(subject="another-verified-alpha")
        self.assertNotEqual(new_subject.returncode, 0)
        wrong_user = self.invoke(user="beta", profile="p-beta")
        self.assertNotEqual(wrong_user.returncode, 0)
        self.assertEqual(self.psql('SELECT "UserId", "Subject" FROM "FirebaseIdentityBindings";').stdout.strip(), "alpha|verified-alpha")

    def test_rejects_unreviewed_mismatched_and_competing_accounts_without_writes(self):
        invalid = "Invalid reconciliation input"
        mismatched = "Reviewed account/profile is not active or no longer matches"
        competing = "Competing account evidence"
        base = {"user": "beta", "profile": "p-beta", "subject": "verified-beta"}
        probes = [
            (base | {"profile": "p-alpha"}, mismatched),
            (base | {"subject": "contested-subject"}, competing),
            ({"user": "gamma", "profile": "p-gamma", "subject": "verified-gamma"}, competing),
            ({"user": "delta", "profile": "p-delta", "subject": "verified-delta"}, mismatched),
            (base | {"EB_BINDING_APPROVAL_ID": ""}, invalid),
            (base | {"EB_BINDING_ISSUER": "https://securetoken.google.com/wrong"}, invalid),
            (base | {"EB_BINDING_OPERATOR_LOGIN": "wrong-login"}, invalid),
            (base | {"EB_BINDING_DATABASE": "wrong-db"}, invalid),
        ]
        for probe, message in probes:
            with self.subTest(probe=probe):
                result = self.invoke(**probe)
                self.assertNotEqual(result.returncode, 0, result.stdout)
                self.assertIn(message, result.stderr)
                self.assertNotIn("verified-beta", result.stderr)
        self.assertEqual(self.psql('SELECT count(*) FROM "FirebaseIdentityBindings" WHERE "UserId" <> \'alpha\';').stdout.strip(), "0")


if __name__ == "__main__":
    unittest.main()

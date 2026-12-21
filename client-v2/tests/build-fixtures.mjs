// Do not promote the test build. This command replaces local .next with a demo config.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { join } from "node:path";
const env = {
  ...process.env,
  NEXT_PUBLIC_API_URL: "http://127.0.0.1:3472",
  NEXT_PUBLIC_FIREBASE_API_KEY: "demo-test-only",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-expertbridge",
  NEXT_PUBLIC_FIREBASE_APP_ID: "demo-test",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "demo-expertbridge.firebaseapp.com",
  // Storage origin and the production presigner values (tests/media-browser.mjs).
  NEXT_PUBLIC_MEDIA_ORIGIN: "https://storage.example.invalid",
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
  W1_FIXTURES: "1",
  NEXT_TELEMETRY_DISABLED: "1",
};
const run = (args) =>
  execFileSync(process.execPath, args, { env, stdio: "inherit" });
run(["node_modules/next/dist/bin/next", "build"]);
// Only app code, not the gallery, loopback driver or mock responses, may ship.
for (const subtree of [".next/static/chunks", ".next/server"]) {
  for (const name of readdirSync(subtree, { recursive: true })) {
    if (!name.endsWith(".js")) continue;
    const source = readFileSync(join(subtree, name), "utf8");
    assert.ok(
      !/Local test host only|local-placeholder|synthetic-local-session|hidden-identity|staging-only-driver|Monday at 10 works|Span · ExpertBridge design library/.test(
        source,
      ),
      `Test code in ${name}`,
    );
  }
}
run(["tests/architecture.mjs"]);

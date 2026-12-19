import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const dir = ".next/standalone";
assert.ok(
  existsSync(join(dir, "server.js")),
  "Missing standalone server entry",
);
assert.equal(
  readFileSync(join(dir, ".next/BUILD_ID"), "utf8"),
  readFileSync(".next/BUILD_ID", "utf8"),
);
for (const name of readdirSync(dir, { recursive: true })) {
  assert.doesNotMatch(
    name,
    /(^|\/)\.env(?:\.|$)|^(gallery|tests)\//,
    `Unexpected build input: ${name}`,
  );
}
assert.ok(existsSync(".next/static/chunks"));
assert.ok(existsSync("public/span/Brand-Lockup.svg"));
console.log("PASS standalone entry, build identity and asset inputs");

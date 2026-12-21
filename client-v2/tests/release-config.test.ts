import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { releaseProblems } from "../src/contracts/media";

const read = (path: string) => readFileSync(path, "utf8");
const pkg = JSON.parse(read("package.json"));

/** Every NEXT_PUBLIC_* setting the shipped code reads. */
function publicSettings() {
  const names = new Set<string>();
  for (const name of readdirSync("src", { recursive: true }) as string[]) {
    if (!/\.tsx?$/.test(name)) continue;
    for (const m of read(join("src", name)).matchAll(
      /process\.env\.(NEXT_PUBLIC_[A-Z_]+)/g,
    ))
      names.add(m[1]);
  }
  return [...names].sort();
}

test("client-v2/netlify.toml is the runnable Netlify configuration the runbook names", () => {
  assert.ok(existsSync("netlify.toml"), "client-v2/netlify.toml is missing");
  const toml = read("netlify.toml");
  const value = (key: string) =>
    toml.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m"))?.[1];
  assert.equal(value("base"), "client-v2");
  assert.equal(value("publish"), ".next");
  assert.equal(value("command"), "npm run build");
  assert.equal(value("package"), "@netlify/plugin-nextjs");
  assert.equal(value("EB_RELEASE_BUILD"), "1");
  assert.equal(value("NODE_VERSION"), read(".nvmrc").trim());
  assert.equal(value("NPM_VERSION"), pkg.packageManager.replace("npm@", ""));
  // The adapter is pinned, never floating, and the legacy SPA fallback is not inherited.
  assert.match(
    pkg.devDependencies["@netlify/plugin-nextjs"],
    /^\d+\.\d+\.\d+$/,
  );
  assert.doesNotMatch(toml, /^\s*\[\[redirects\]\]/m);
  assert.match(toml, /for = "\/_next\/static\/\*"[\s\S]*immutable/);
});

test("every compiled public setting is required by release builds and documented everywhere", () => {
  const settings = publicSettings();
  for (const name of [
    "NEXT_PUBLIC_API_URL",
    "NEXT_PUBLIC_MEDIA_ORIGIN",
    "NEXT_PUBLIC_MEDIA_CACHE_CONTROL",
    "NEXT_PUBLIC_MEDIA_MAX_SIZE",
  ])
    assert.ok(settings.includes(name), name);
  const missing = releaseProblems({}).join("\n");
  const dockerfile = read("Dockerfile");
  const example = read(".env.example");
  const runbook = read("docs/RELEASE.md");
  const netlify = read("netlify.toml");
  for (const name of settings) {
    assert.match(missing, new RegExp(name), `release gate: ${name}`);
    assert.match(
      dockerfile,
      new RegExp(`^ARG ${name}$`, "m"),
      `Dockerfile: ${name}`,
    );
    assert.match(
      example,
      new RegExp(`^${name}=`, "m"),
      `.env.example: ${name}`,
    );
    assert.ok(
      runbook.includes(name) ||
        runbook.includes(name.replace(/^NEXT_PUBLIC_FIREBASE_/, "_")),
      `docs/RELEASE.md: ${name}`,
    );
    assert.ok(
      netlify.includes(name) ||
        netlify.includes(name.replace(/^NEXT_PUBLIC_FIREBASE_/, "")),
      `netlify.toml: ${name}`,
    );
  }
  assert.match(dockerfile, /EB_RELEASE_BUILD=1 [^\n]*npm run build/);
});

test("the release runbook and hosting record reference only files that exist", () => {
  for (const doc of [
    "docs/RELEASE.md",
    "design/P1-hosting.md",
    "design/P3-release.md",
  ]) {
    const text = read(doc);
    for (const [, path] of text.matchAll(
      /`((?:client-v2\/|client\/|tests\/|design\/|docs\/|src\/)[\w./-]+\.(?:toml|mjs|ts|tsx|sh|md|json|cs))`/g,
    )) {
      const local = path.startsWith("client-v2/")
        ? path.slice("client-v2/".length)
        : path.startsWith("client/")
          ? join("..", path)
          : path;
      assert.ok(existsSync(local), `${doc} references missing ${path}`);
    }
  }
  assert.doesNotMatch(read("design/P1-hosting.md"), /W1 · decided/);
});

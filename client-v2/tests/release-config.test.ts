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

// #413 J2: a release build talks only to approved deployed services. The judge's sync.log:3
// showed `http://localhost:4131` accepted as the release media origin.
const release = {
  NEXT_PUBLIC_API_URL: "https://api.expertbridge.net",
  NEXT_PUBLIC_FIREBASE_API_KEY: "key",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "expert-bridge.firebaseapp.com",
  NEXT_PUBLIC_FIREBASE_APP_ID: "app",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "expert-bridge",
  NEXT_PUBLIC_MEDIA_ORIGIN:
    "https://expertbridge-media.s3.eu-central-1.amazonaws.com",
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
};

test("J2: release validation refuses non-HTTPS, loopback, private and reserved origins", () => {
  assert.deepEqual(releaseProblems(release), []);
  assert.match(
    releaseProblems({
      ...release,
      NEXT_PUBLIC_MEDIA_ORIGIN: "http://localhost:4131",
    }).join("\n"),
    /NEXT_PUBLIC_MEDIA_ORIGIN/,
    "judge sync.log:3",
  );
  for (const origin of [
    "http://localhost:4131",
    "https://localhost:4131",
    "http://127.0.0.1:3472",
    "https://127.0.0.1",
    "https://[::1]:4131",
    "https://10.0.0.5",
    "https://172.20.1.1",
    "https://192.168.1.10",
    "https://169.254.10.20",
    "https://minio.localhost",
    "https://storage.example.invalid",
    "https://media.example.com",
    "https://bucket.test",
    "https://storage.local",
    "https://storage",
    "http://expertbridge-media.s3.eu-central-1.amazonaws.com",
  ])
    for (const name of ["NEXT_PUBLIC_MEDIA_ORIGIN", "NEXT_PUBLIC_API_URL"]) {
      const problems = releaseProblems({ ...release, [name]: origin });
      assert.equal(problems.length, 1, `${name}=${origin}: ${problems}`);
      assert.match(problems[0], new RegExp(name), `${name}=${origin}`);
    }
});

test("J2: only an explicit fixture build accepts the rehearsals' loopback and reserved origins", async () => {
  const fixture = {
    ...release,
    NEXT_PUBLIC_API_URL: "http://127.0.0.1:3472",
    NEXT_PUBLIC_MEDIA_ORIGIN: "https://media.example.invalid",
  };
  assert.equal(releaseProblems(fixture).length, 2);
  assert.deepEqual(releaseProblems(fixture, { fixture: true }), []);
  // A fixture build still needs every value, exactly.
  assert.match(
    releaseProblems(
      { ...fixture, NEXT_PUBLIC_MEDIA_CACHE_CONTROL: " public" },
      { fixture: true },
    ).join("\n"),
    /NEXT_PUBLIC_MEDIA_CACHE_CONTROL/,
  );
  assert.match(
    releaseProblems(
      { ...fixture, NEXT_PUBLIC_MEDIA_ORIGIN: undefined },
      { fixture: true },
    ).join("\n"),
    /NEXT_PUBLIC_MEDIA_ORIGIN/,
  );
  const { PHASE_PRODUCTION_BUILD } = await import("next/constants");
  const saved = { ...process.env };
  try {
    Object.assign(process.env, release, {
      NEXT_PUBLIC_MEDIA_ORIGIN: "http://localhost:4131",
      EB_RELEASE_BUILD: "1",
    });
    delete process.env.EB_FIXTURE_BUILD;
    const { default: nextConfig } = await import("../next.config");
    assert.throws(
      () => nextConfig(PHASE_PRODUCTION_BUILD),
      /NEXT_PUBLIC_MEDIA_ORIGIN/,
    );
    process.env.EB_FIXTURE_BUILD = "1";
    assert.ok(nextConfig(PHASE_PRODUCTION_BUILD));
  } finally {
    for (const name of Object.keys(process.env))
      if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
  // The flag is set only by the offline rehearsals, never by a deployable configuration.
  assert.match(
    read("tests/hosting/netlify-rehearse.mjs"),
    /EB_FIXTURE_BUILD: "1"/,
  );
  assert.match(
    read("tests/hosting/clean-proof.sh"),
    /--build-arg EB_FIXTURE_BUILD=1/,
  );
  assert.match(read("Dockerfile"), /^ARG EB_FIXTURE_BUILD$/m);
  for (const deployable of ["netlify.toml", ".env.example"])
    assert.doesNotMatch(read(deployable), /EB_FIXTURE_BUILD\s*=/, deployable);
});

test("J2: CI keeps decoded-image and video playback for both discussions", () => {
  const workflow = read("../.github/workflows/span-gallery.yml");
  assert.match(workflow, /run: npm run test:e2e/);
  assert.match(read("tests/build-fixtures.mjs"), /tests\/architecture\.mjs/);
  assert.match(
    read("tests/architecture.mjs"),
    /media-browser\.mjs[\s\S]*mediaFlow/,
  );
  const media = read("tests/media-browser.mjs");
  for (const discussion of ["post reply", "job question"])
    assert.match(
      media,
      new RegExp(`discussionPlays\\(\\s*"${discussion}"`),
      discussion,
    );
});

// #413 J29: what the offline rehearsal cannot prove is the owner's, and it is written down.
test("J29: the runbook lists the steps that need the owner, and the rehearsal accepts no CLI 404", () => {
  const runbook = read("docs/RELEASE.md");
  const owner = runbook.match(/## Owner-required steps[\s\S]*?(?=\n## )/)?.[0];
  assert.ok(owner, "docs/RELEASE.md has no owner-required section");
  for (const step of [
    /host and domain approval/i,
    /draft deploy/i,
    /deployed-artifact proof/i,
    /403/,
  ])
    assert.match(owner, step);
  const rehearsal = read("tests/hosting/netlify-rehearse.mjs");
  assert.doesNotMatch(rehearsal, /\[\s*status\s*,\s*404\s*\]/);
  assert.doesNotMatch(rehearsal, /includes\(res\.status\)/);
});

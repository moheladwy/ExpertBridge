// #413 third ruling: L6 (reproducible Netlify CLI install), the J29 release gaps (a draft on a
// new Netlify project, build/runtime separation on the adapter, owner-gated proofs) and the J10
// decision record.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");
/** The text of a markdown section, from its heading to the next heading of the same level. */
function section(doc: string, heading: RegExp, level = 2) {
  const marks = "#".repeat(level);
  const lines = doc.split("\n");
  const start = lines.findIndex(
    (line) => line.startsWith(marks + " ") && heading.test(line),
  );
  assert.ok(start >= 0, `no section ${heading}`);
  const end = lines.findIndex(
    (line, i) => i > start && new RegExp(`^#{1,${level}} `).test(line),
  );
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

test("L6: CI installs netlify-cli from a committed lockfile, never a floating global install", () => {
  const workflow = read("../.github/workflows/span-gallery.yml");
  const job = workflow.slice(
    workflow.indexOf("\n  netlify:"),
    workflow.indexOf("\n  architecture:"),
  );
  assert.doesNotMatch(job, /npm (install|i) (--global|-g)\b/);
  assert.doesNotMatch(job, /NETLIFY_CLI: netlify\b/);
  assert.match(
    job,
    /cp tests\/hosting\/netlify-cli\/package\.json tests\/hosting\/netlify-cli\/package-lock\.json/,
  );
  assert.match(job, /npm ci --prefix "\$cli"/);
  assert.match(job, /NETLIFY_CLI=\$cli\/node_modules\/\.bin\/netlify/);
  assert.match(
    job,
    /client-v2\/tests\/hosting\/netlify-cli\/package-lock\.json/,
  );
  // The step that ran the rehearsal still does.
  assert.match(job, /run: node tests\/hosting\/netlify-rehearse\.mjs/);

  const manifest = JSON.parse(read("tests/hosting/netlify-cli/package.json"));
  const lock = JSON.parse(read("tests/hosting/netlify-cli/package-lock.json"));
  const pinned = manifest.dependencies["netlify-cli"];
  assert.match(pinned, /^\d+\.\d+\.\d+$/, "exact version");
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
  assert.equal(lock.packages["node_modules/netlify-cli"].version, pinned);
  // Every downloaded package is pinned to a registry tarball with an integrity hash.
  for (const [path, entry] of Object.entries(
    lock.packages as Record<
      string,
      { resolved?: string; integrity?: string; link?: boolean }
    >,
  )) {
    if (!path || entry.link) continue;
    assert.match(
      entry.resolved ?? "",
      /^https:\/\/registry\.npmjs\.org\//,
      path,
    );
    assert.match(entry.integrity ?? "", /^sha512-/, path);
  }
  // The documented version is the lockfile's.
  assert.match(read("docs/RELEASE.md"), new RegExp(`netlify-cli ${pinned}`));
  assert.match(
    read("tests/hosting/netlify-rehearse.mjs"),
    /netlify-cli\/package\.json/,
  );
});

test("J29: the rehearsal builds without runtime settings and proves they never enter the artifact", () => {
  const rehearsal = read("tests/hosting/netlify-rehearse.mjs");
  // A separate adapter build whose environment has the runtime settings removed.
  assert.match(rehearsal, /spawnSync\(cli, \["build", "--offline"\]/);
  assert.match(
    rehearsal,
    /for \(const name of Object\.keys\(runtime\)\) delete base\[name\]/,
  );
  assert.match(rehearsal, /env: base,/);
  // The runtime values are distinct from every build-time value.
  assert.match(rehearsal, /NEXT_PUBLIC_API_URL: buildApi/);
  // After serve's own build, no artifact file carries a runtime value, with a positive control.
  assert.match(rehearsal, /assert\.deepEqual\(\s*scan\(markers\),\s*\[\]/);
  assert.match(rehearsal, /scan\(\[new URL\(buildApi\)\.host\]\)/);
  for (const dir of [
    ".netlify/functions-internal",
    ".netlify/edge-functions",
    ".netlify/static",
  ])
    assert.ok(rehearsal.includes(`"${dir}"`), dir);
  // And the served function and edge proxy use them.
  assert.match(rehearsal, /runtime SITE_ORIGIN/);
  assert.match(rehearsal, /Runtime settings reached the server function/);
});

test("J29: the next step is a draft on a new Netlify project; the expert-bridge site stays untouched", () => {
  const runbook = read("docs/RELEASE.md");
  const draft = section(runbook, /Draft deployment/);
  assert.match(draft, /new Netlify project/i);
  assert.match(draft, /netlify sites:create/);
  assert.match(draft, /own domain|custom domain/i);
  assert.match(draft, /expertbridge-stg-413/);
  assert.match(draft, /Authorized domains/i);
  assert.match(draft, /staging storage/i);
  assert.match(draft, /staging API/i);
  assert.match(draft, /Never touched by the draft[\s\S]*`expert-bridge`/);
  // The draft never locks, reconfigures or deploys to the production site.
  assert.doesNotMatch(draft, /Lock to stop auto publishing/);
  assert.doesNotMatch(draft, /switch the site's base directory/i);
  assert.doesNotMatch(draft, /--site expert-bridge|--site <id>/);
  assert.doesNotMatch(draft, /env:set EB_FIXTURE_BUILD/);
  // Teardown.
  const teardown = section(draft, /Teardown/, 3);
  for (const step of [
    /netlify sites:delete/,
    /DNS/,
    /authorized domains/i,
    /CORS/,
    /token/i,
  ])
    assert.match(teardown, step);
  // Every draft setting is listed, with staging values, beside the production column.
  const config = section(runbook, /Configuration/);
  assert.match(
    config,
    /\| Draft \(new project, staging services\)\s*\| Production/,
  );
  for (const name of [
    "NEXT_PUBLIC_API_URL",
    "NEXT_PUBLIC_MEDIA_ORIGIN",
    "NEXT_PUBLIC_MEDIA_CACHE_CONTROL",
    "NEXT_PUBLIC_MEDIA_MAX_SIZE",
    "SERVER_API_URL",
    "SITE_ORIGIN",
  ])
    assert.match(draft + config, new RegExp(name));
  // The production cutover is a separate, owner-gated section.
  const cutover = section(runbook, /Production cutover/);
  assert.match(cutover, /owner-gated|owner has approved/i);
  assert.match(cutover, /Lock to stop/);
  assert.match(runbook, /production host is \*\*not approved\*\*/);
  assert.ok(
    runbook.indexOf("## 5. Draft deployment") <
      runbook.indexOf("## 7. Production cutover"),
  );
});

test("J29: the owner-gated proofs are listed: client 403, hydration, hosted media, timings, deployed restore", () => {
  const runbook = read("docs/RELEASE.md");
  const proofs = section(runbook, /Owner-gated proofs/);
  for (const proof of [
    /client-visible 403/i,
    /hydration/i,
    /hosted media/i,
    /timings/i,
    /deployed restore/i,
  ])
    assert.match(proofs, proof);
  const steps = section(runbook, /Owner-required steps/);
  assert.match(steps, /new Netlify project/);
  assert.match(steps, /not approved/i);
  const p3 = read("design/P3-release.md");
  assert.match(p3, /new Netlify project/);
  assert.doesNotMatch(
    section(p3, /Open items/),
    /lock auto-publishing on the\s+`expert-bridge` site/,
  );
  for (const proof of [/403/, /hydration/i, /media/i, /timings/i, /restore/i])
    assert.match(section(p3, /Open items/), proof);
});

test("J10: the viewer-cache decision record states the exception and points at existing tests", () => {
  const adr = read("docs/adr/0001-viewer-cache.md");
  assert.match(adr, /createSlice/);
  assert.match(adr, /configureStore/);
  assert.match(adr, /createApi/);
  for (const reason of [
    /cursor/i,
    /held append/i,
    /warm Back/i,
    /evict/i,
    /generation/i,
  ])
    assert.match(adr, reason);
  assert.match(adr, /design exception/i);
  assert.match(adr, /owner/i);
  const tests = [...adr.matchAll(/`(tests\/[\w./-]+)`/g)].map((m) => m[1]);
  assert.ok(tests.length >= 5, "the guarantees name their tests");
  for (const path of tests) assert.ok(existsSync(path), path);
  // Quoted test titles exist in the files they are attributed to.
  for (const [, file, title] of adr.matchAll(
    /`(tests\/[\w.-]+\.test\.tsx?)` "([^"]+?)(?:…)?"/g,
  ))
    assert.ok(read(file).includes(title), `${file}: ${title}`);
});

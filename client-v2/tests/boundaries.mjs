import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { resolve, dirname, join, sep } from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import ts from "typescript";
const root = realpathSync("src") + sep;
for (const name of readdirSync("src", { recursive: true })) {
  if (!/\.tsx?$/.test(name)) continue;
  const file = realpathSync(join("src", name));
  assert.ok(file.startsWith(root));
  for (const { fileName: source } of ts.preProcessFile(
    readFileSync(file, "utf8"),
    true,
    true,
  ).importedFiles) {
    const target = source.startsWith("@/")
      ? resolve("src", source.slice(2))
      : source.startsWith(".")
        ? resolve(dirname(file), source)
        : null;
    if (target)
      assert.ok(target.startsWith(root), `${name} references ${source}`);
    else
      assert.doesNotMatch(source, /^(?:\/|react-router|client\/|client-v2\/)/);
  }
}
const dir = mkdtempSync(resolve(".boundary-"));
try {
  mkdirSync(join(dir, "app"));
  writeFileSync(
    join(dir, "next.config.mjs"),
    `export default {turbopack:{root:${JSON.stringify(process.cwd())}}}`,
  );
  writeFileSync(
    join(dir, "app/layout.jsx"),
    "export default function Layout({children}){return <html><body>{children}</body></html>}",
  );
  writeFileSync(
    join(dir, "app/page.jsx"),
    `'use client'; import {privateRead} from './private';export default function Page(){return <p>{privateRead()}</p>}`,
  );
  writeFileSync(
    join(dir, "app/private.js"),
    `import 'server-only';export function privateRead(){return 'boundary test'}`,
  );
  const result = spawnSync(
    process.execPath,
    ["node_modules/next/dist/bin/next", "build", dir],
    { encoding: "utf8", timeout: 90000 },
  );
  const log = result.stdout + result.stderr;
  assert.equal(result.status, 1, log.slice(-1400));
  assert.match(log, /server-only/i);
  assert.match(log, /Client Component/i);
  console.log(
    "PASS isolated imports; Next rejected a transitive server-only dependency in a Client Component",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

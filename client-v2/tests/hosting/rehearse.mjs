// Linux only. One disposable network namespace, no published ports or external API.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  rmSync,
  renameSync,
  readdirSync,
  lstatSync,
  chmodSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    timeout: 60000,
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
const nginx =
  "nginxinc/nginx-unprivileged:stable-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03";
const vite = resolve(process.env.VITE_DIST || ".");
assert.ok(
  process.env.VITE_DIST && !lstatSync(vite).isSymbolicLink(),
  "Provide VITE_DIST from the isolated baseline build",
);
assert.ok(process.getuid() > 0, "Use an unprivileged user");
const files = readdirSync(vite, { recursive: true }).sort();
const manifest = {};
for (const path of files) {
  const info = lstatSync(join(vite, path));
  assert.ok(info.isFile() || info.isDirectory(), "Non-regular input: " + path);
  if (info.isFile()) manifest["/" + path] = sha(readFileSync(join(vite, path)));
}
const entry = readFileSync(join(vite, "index.html"), "utf8");
const expected = { "/index.html": manifest["/index.html"] };
for (const [, path] of entry.matchAll(/(?:href|src)="(\/assets\/[^"?]+)"/g)) {
  assert.ok(manifest[path]);
  expected[path] = manifest[path];
}
assert.ok(Object.keys(expected).some((x) => x.endsWith(".js")));
console.log(
  "Vite snapshot",
  Object.keys(manifest).length,
  "files; manifest SHA-256",
  sha(JSON.stringify(manifest)),
);
const work = mkdtempSync(join(tmpdir(), "eb-rehearse-"));
const config = join(work, "config"),
  probe = join(work, "probe");
const common = [
  "--read-only",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  "--pids-limit=128",
  "--tmpfs",
  "/tmp:rw,noexec,nosuid,size=32m",
];
let app, proxy;
const failures = [];
async function attempt(action) {
  try {
    await action();
  } catch (error) {
    failures.push(error);
  }
}
function select(mode) {
  assert.ok(["vite", "next"].includes(mode));
  const body =
    mode === "vite"
      ? "location / { root /vite; try_files $uri /index.html; }"
      : readFileSync("deploy/next-locations.conf", "utf8");
  writeFileSync(
    join(config, "pending.conf"),
    `add_header X-Proof-Host ${mode} always; ${body}`,
  );
  // The initial Vite config is validated by nginx at startup; later loads are preflighted.
  if (proxy)
    docker("exec", proxy, "nginx", "-t", "-c", "/proof/nginx-test.conf");
  renameSync(join(config, "pending.conf"), join(config, "active.conf"));
  if (proxy) docker("kill", "--signal=HUP", proxy);
}
async function verify(mode) {
  const output = docker("exec", app, "node", "/probe/verify.mjs", mode);
  console.log(output.replace(/^DOCUMENT .+$/m, ""));
  if (mode === "next") {
    const html = Buffer.from(output.match(/^DOCUMENT (.+)$/m)[1], "base64");
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    await attempt(async () => {
      const page = await browser.newPage({ javaScriptEnabled: false });
      // Replay the exact response bytes. No browser egress to the host or internet.
      await page.route("**/*", (route) =>
        route.request().isNavigationRequest()
          ? route.fulfill({ body: html, contentType: "text/html", status: 404 })
          : route.abort(),
      );
      await page.goto("https://probe.invalid/posts/unavailable");
      const heading = page.getByRole("heading", {
        level: 1,
        name: "Page not found",
      });
      assert.ok(await heading.isVisible());
      console.log(
        "PASS visible JS-off 404 in Chromium using captured TLS response",
      );
    });
    await attempt(() => browser.close());
  }
}
let restoreMs;
try {
  mkdirSync(config);
  mkdirSync(probe);
  chmodSync(probe, 0o755);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      join(config, "key.pem"),
      "-out",
      join(config, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  copyFileSync(join(config, "cert.pem"), join(probe, "ca.pem"));
  copyFileSync("tests/hosting/verify.mjs", join(probe, "verify.mjs"));
  writeFileSync(join(probe, "vite.json"), JSON.stringify(manifest));
  for (const name of readdirSync(probe)) chmodSync(join(probe, name), 0o644);
  const nginxConfig = readFileSync("tests/hosting/nginx.conf", "utf8");
  const testConfig = nginxConfig.replace(
    "include /proof/active.conf;",
    "include /proof/pending.conf;",
  );
  assert.notEqual(
    testConfig,
    nginxConfig,
    "Missing active nginx config include",
  );
  writeFileSync(join(config, "nginx.conf"), nginxConfig);
  writeFileSync(join(config, "nginx-test.conf"), testConfig);
  select("vite");
  const image = process.env.PROOF_IMAGE;
  assert.match(
    image ?? "",
    /^sha256:[0-9a-f]{64}$/,
    "PROOF_IMAGE must be the image ID written by docker build --iidfile",
  );
  console.log("Standalone image", image);
  app = docker(
    "run",
    "-d",
    ...common,
    "--network",
    "none",
    "--memory=512m",
    "--cpus=1",
    "-e",
    "SITE_ORIGIN=https://127.0.0.1:8443",
    "-e",
    "SERVER_API_URL=http://127.0.0.1:3472",
    "-v",
    probe + ":/probe:ro",
    image,
  );
  for (let i = 0; ; i++) {
    const state = docker(
      "inspect",
      "--format",
      "{{.State.Health.Status}}",
      app,
    );
    if (state === "healthy") break;
    assert.ok(
      state === "starting" && i < 40,
      "Standalone health failed: " + state,
    );
    await delay(500);
  }
  proxy = docker(
    "run",
    "-d",
    ...common,
    "--memory=96m",
    "--cpus=0.5",
    "--network",
    "container:" + app,
    "--user",
    `${process.getuid()}:${process.getgid()}`,
    "-v",
    config + ":/proof:ro",
    "-v",
    vite + ":/vite:ro",
    "--entrypoint",
    "nginx",
    nginx,
    "-c",
    "/proof/nginx.conf",
    "-g",
    "daemon off;",
  );
  await verify("vite");
  await attempt(async () => {
    select("next");
    await verify("next");
  });
  // Even a failed reload may change the active file. Try restoring and verifying separately.
  const start = performance.now();
  await attempt(() => select("vite"));
  await attempt(() => verify("vite"));
  restoreMs = performance.now() - start;
} catch (error) {
  failures.push(error);
} finally {
  const containers = [proxy, app].filter(Boolean);
  if (failures.length)
    for (const id of containers)
      await attempt(() => console.error(docker("logs", "--tail", "10", id)));
  for (const id of containers) await attempt(() => docker("rm", "-f", id));
  await attempt(() => rmSync(work, { recursive: true, force: true }));
}
if (failures.length === 1) throw failures[0];
if (failures.length > 1)
  throw new AggregateError(failures, "Hosting rehearsal failed", {
    cause: failures[0],
  });
console.log(
  "PASS isolated Vite -> Next -> Vite; restore through byte verification (ms):",
  restoreMs.toFixed(1),
);

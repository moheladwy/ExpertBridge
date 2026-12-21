// Rehearse the Netlify artifact defined by client-v2/netlify.toml, offline. Nothing is deployed
// and no login is used.
//
// 1. `netlify build --offline` with the build settings only: the release gate and
//    @netlify/plugin-nextjs must build without any runtime setting.
// 2. `netlify serve --offline` with the runtime settings added. The CLI runs its own build in the
//    same process before serving, so the runtime values are in that build's environment too.
//    Separation is therefore proven on the artifact itself: after that build no file the deploy
//    would upload (or the .next output it is made from) contains a runtime value, and the server
//    function and the proxy edge function still answer with those values (#413 J29).
//
// Run from client-v2 in a regular (non-worktree) clean checkout, with the CLI installed from
// tests/hosting/netlify-cli/package-lock.json (docs/RELEASE.md §1):
//   NETLIFY_CLI=/path/to/netlify node tests/hosting/netlify-rehearse.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const cli = process.env.NETLIFY_CLI ?? "netlify";
// The rehearsed CLI is the lockfile's, never whatever a global install resolved (#413 L6).
const pinned = JSON.parse(
  readFileSync(new URL("./netlify-cli/package.json", import.meta.url), "utf8"),
).dependencies["netlify-cli"];
const version = spawnSync(cli, ["--version"], { encoding: "utf8" });
assert.match(
  version.stdout ?? "",
  new RegExp(`^netlify-cli/${pinned.replaceAll(".", "\\.")} `),
  `${cli} is not netlify-cli ${pinned}: ${version.stdout}${version.stderr}`,
);
const site = "http://127.0.0.1:3495";
// The runtime API. Only it answers: the browser API compiled into the build (below) is a
// different, closed port, so a page that shows fixture content was read through SERVER_API_URL.
const api = "http://127.0.0.1:3496";
const buildApi = "http://127.0.0.1:3497";
const runtimeOrigin = "https://runtime-site-origin.example.invalid";
const ok = "424dc474-4537-4064-95d8-798dc2c80575";
const missing = "424dc474-4537-4064-95d8-798dc2c80576";
const denied = "424dc474-4537-4064-95d8-798dc2c80577";
const limited = "424dc474-4537-4064-95d8-798dc2c80578";
const offline = "424dc474-4537-4064-95d8-798dc2c80579";
const post = {
  id: ok,
  title: "Runtime settings reached the server function",
  content:
    "The anonymous read used SERVER_API_URL from the runtime environment, not the build.",
  author: { firstName: "Amr", lastName: "Salem" },
  upvotes: 3,
  downvotes: 0,
  comments: 0,
  tags: [],
  medias: [],
};
const job = {
  id: denied,
  title: "Hidden job title must not render",
  content: "A job whose visibility check is denied.",
  author: { id: ok, firstName: "Amr", lastName: "Salem" },
  budget: 100,
  area: "Cairo",
  upvotes: 0,
  downvotes: 0,
  comments: 0,
};
const seen = [];
const fixture = createServer((req, res) => {
  seen.push(req.method + " " + req.url);
  const send = (status, body) => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      ...(status === 429 ? { "Retry-After": "17" } : {}),
    });
    res.end(JSON.stringify(body));
  };
  if (req.url === "/api/posts/feed")
    return send(200, { posts: [post], pageInfo: { hasNextPage: false } });
  if (req.url === "/api/jobpostings/feed") return send(200, []);
  if (req.url === `/api/posts/${ok}`) return send(200, post);
  if (req.url === `/api/posts/${ok}/comments`) return send(200, []);
  if (req.url === `/api/jobpostings/${denied}`) return send(200, job);
  if (req.url === `/api/jobPostings/${denied}/comments`) return send(403, {});
  if (req.url === `/api/profiles/${limited}`) return send(429, {});
  if (req.url === `/api/jobpostings/${offline}`) return send(503, {});
  return send(404, {});
});
fixture.listen(3496, "127.0.0.1");
await once(fixture, "listening");

const settings = {
  // A loopback API and reserved storage name: only an explicit fixture build accepts them (J2).
  EB_FIXTURE_BUILD: "1",
  NEXT_PUBLIC_API_URL: buildApi,
  NEXT_PUBLIC_FIREBASE_API_KEY: "demo-test-only",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-expertbridge",
  NEXT_PUBLIC_FIREBASE_APP_ID: "demo-test",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "demo-expertbridge.firebaseapp.com",
  NEXT_PUBLIC_MEDIA_ORIGIN: "https://media.example.invalid",
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
};
const runtime = { SERVER_API_URL: api, SITE_ORIGIN: runtimeOrigin };
const base = { ...process.env, ...settings, BROWSER: "none" };
delete base.NETLIFY_AUTH_TOKEN;
for (const name of Object.keys(runtime)) delete base[name];

// What a deploy uploads (static files, server function, edge functions) and the build output
// they are generated from. Serve-time state elsewhere in .netlify is not part of the artifact.
const artifact = [
  ".next",
  ".netlify/static",
  ".netlify/functions-internal",
  ".netlify/edge-functions",
];
const markers = [new URL(api).host, new URL(runtimeOrigin).hostname];
function scan(needles) {
  const found = [];
  for (const root of artifact) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root, { recursive: true })) {
      const file = join(root, name);
      if (file.startsWith(join(".next", "cache"))) continue;
      let text;
      try {
        text = readFileSync(file, "latin1");
      } catch {
        continue; // a directory
      }
      for (const needle of needles)
        if (text.includes(needle)) found.push(`${file}: ${needle}`);
    }
  }
  return found;
}
const tail = (text) => text.slice(-6000);

// 1. The adapter build with no runtime setting in its environment.
const built = spawnSync(cli, ["build", "--offline"], {
  env: base,
  encoding: "utf8",
  maxBuffer: 256 * 1024 * 1024,
});
assert.equal(
  built.status,
  0,
  "netlify build without runtime settings\n" +
    tail(built.stdout + built.stderr),
);
for (const root of [".netlify/functions-internal", ".netlify/edge-functions"])
  assert.ok(existsSync(root), `netlify build produced no ${root}`);
console.log(
  "PASS adapter build (release gate, @netlify/plugin-nextjs) without SERVER_API_URL or SITE_ORIGIN",
);

// 2. Serve with the runtime settings. Its own build sees them too; the artifact must not.
const env = { ...base, ...runtime };
const serve = spawn(cli, ["serve", "--offline", "--port", "3495"], {
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
serve.stdout.on("data", (d) => (log += d));
serve.stderr.on("data", (d) => (log += d));
// The local Netlify proxy can label an uncompressed function body as gzip; ask for identity.
const get = (path, init) =>
  fetch(site + path, {
    redirect: "manual",
    headers: { "Accept-Encoding": "identity" },
    ...init,
  }).then(async (r) => ({
    status: r.status,
    headers: r.headers,
    body: await r.text(),
  }));
const meta = (html) =>
  html.match(/<meta name="robots" content="([^"]+)"/)?.[1] ?? null;
try {
  for (let i = 0; ; i++) {
    if (serve.exitCode !== null) throw Error("netlify serve exited\n" + log);
    if (i > 600)
      throw Error("netlify serve did not start\n" + log.slice(-4000));
    try {
      if ((await fetch(site + "/health")).ok) break;
    } catch {}
    await delay(1000);
  }
  // The serve build had the runtime values in its environment; none reached the artifact.
  // Control: the build-time browser API origin is compiled in, so the scan does see values.
  assert.deepEqual(
    scan(markers),
    [],
    "runtime values compiled into the artifact",
  );
  assert.ok(scan([new URL(buildApi).host]).length, "scan control");
  const landing = await get("/");
  assert.equal(landing.status, 200);
  assert.match(landing.body, /Runtime settings reached the server function/);
  const canonical = (await get(`/posts/${ok}`)).body.match(
    /<link rel="canonical" href="([^"]+)"/,
  )?.[1];
  assert.equal(
    canonical,
    `${runtimeOrigin}/posts/${ok}`,
    "runtime SITE_ORIGIN",
  );
  for (const [path, robots] of [
    ["/", "noindex, nofollow"],
    [`/posts/${ok}`, "noindex, nofollow"],
    ["/login", "noindex, follow"],
    ["/search/u", "noindex, follow"],
    ["/AboutUs", "noindex, nofollow"],
  ]) {
    const page = await get(path);
    assert.equal(page.status, 200, path);
    assert.equal(page.headers.get("x-robots-tag"), robots, path);
    assert.equal(meta(page.body), robots, path);
  }
  console.log(
    "PASS build/runtime separation: no runtime value in the artifact; the server function read SERVER_API_URL and SITE_ORIGIN at runtime; route-consistent robots header and meta",
  );
  // Exact statuses. 429/503 are answered by the proxy (an edge function here, #413 J23) and
  // reach the client unchanged. The proxy reads the document only when SERVER_API_URL is set,
  // so the 429 also proves the edge function received it at runtime. 404 is the function's own. A function 403 cannot be observed
  // through the offline CLI: netlify-cli 27.31.0 (dist/utils/proxy.js, the `proxyRes` handler)
  // retries every 403 or 404 function response against the static `alternativePaths`
  // (`/path.html`, `/path/index.html`) and then answers with its own 404. So the 403 is asserted
  // where it is decided (the function's response in the CLI log) and the client-visible 403 is a
  // draft-deploy check (docs/RELEASE.md, owner-required steps). No CLI 404 is accepted.
  const sent = (path) => {
    const at = log.lastIndexOf(`: GET ${path}\n`);
    return Number(
      log.slice(at).match(/Response with status (\d{3})/)?.[1] ?? NaN,
    );
  };
  const exact = async (path, status, leak) => {
    const res = await get(path);
    assert.equal(res.status, status, path + " client status");
    if (status !== 404)
      assert.match(res.headers.get("cache-control") ?? "", /no-store/, path);
    if (leak) assert.doesNotMatch(res.body, leak, path);
    return res;
  };
  await exact(`/posts/${missing}`, 404);
  assert.equal(sent(`/posts/${missing}`), 404, "function status");
  const throttled = await exact(`/profile/${limited}`, 429);
  assert.equal(throttled.headers.get("retry-after"), "17");
  await exact(`/job/${offline}`, 503);
  const denied403 = await get(`/job/${denied}`);
  assert.equal(sent(`/job/${denied}`), 403, "function status");
  assert.doesNotMatch(denied403.body, /Hidden job title/);
  assert.equal((await get("/unknown-route")).status, 404, "no SPA fallback");
  console.log(
    "PASS exact statuses: 404 missing, 429 + Retry-After throttled, 503 unavailable; function 403 denied (client 403 is a draft-deploy check); no SPA fallback",
  );
  const alias = await get("/aboutus?ref=x");
  assert.equal(alias.status, 307);
  assert.equal(
    new URL(alias.headers.get("location"), site).pathname,
    "/AboutUs",
  );
  const chunk = landing.body.match(/\/_next\/static\/[^"']+\.js/)?.[0];
  assert.ok(chunk, "no hashed asset in the landing HTML");
  const asset = await get(chunk);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
  console.log("PASS proxy edge redirect and immutable hashed assets");
} catch (error) {
  console.error(log.slice(-6000), "\nAPI requests:", seen.slice(-20));
  throw error;
} finally {
  serve.kill("SIGINT");
  fixture.close();
}

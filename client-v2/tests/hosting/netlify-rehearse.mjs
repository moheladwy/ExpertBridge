// Rehearse the Netlify artifact defined by client-v2/netlify.toml, offline: `netlify serve
// --offline` runs the same build (release gate, @netlify/plugin-nextjs) and serves the server
// function and the proxy edge function locally. Nothing is deployed and no login is used.
//
// Run from client-v2 in a regular (non-worktree) clean checkout:
//   NETLIFY_CLI=/path/to/netlify node tests/hosting/netlify-rehearse.mjs
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const cli = process.env.NETLIFY_CLI ?? "netlify";
const site = "http://127.0.0.1:3495";
const api = "http://127.0.0.1:3496";
const ok = "424dc474-4537-4064-95d8-798dc2c80575";
const missing = "424dc474-4537-4064-95d8-798dc2c80576";
const denied = "424dc474-4537-4064-95d8-798dc2c80577";
const limited = "424dc474-4537-4064-95d8-798dc2c80578";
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
    res.writeHead(status, { "Content-Type": "application/json" });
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
  return send(404, {});
});
fixture.listen(3496, "127.0.0.1");
await once(fixture, "listening");

const settings = {
  NEXT_PUBLIC_API_URL: api,
  NEXT_PUBLIC_FIREBASE_API_KEY: "demo-test-only",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-expertbridge",
  NEXT_PUBLIC_FIREBASE_APP_ID: "demo-test",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "demo-expertbridge.firebaseapp.com",
  NEXT_PUBLIC_MEDIA_ORIGIN: "https://media.example.invalid",
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
};
const env = { ...process.env, ...settings, BROWSER: "none" };
delete env.NETLIFY_AUTH_TOKEN;
// Runtime-only settings: never present during the build step above.
Object.assign(env, {
  SERVER_API_URL: api,
  SITE_ORIGIN: "https://staging.example.invalid",
});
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
  const landing = await get("/");
  assert.equal(landing.status, 200);
  assert.match(landing.body, /Runtime settings reached the server function/);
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
    "PASS runtime API settings, route-consistent robots header and meta",
  );
  // The status the server function sent, from the CLI's request log. For a non-2xx function
  // response the local CLI then probes `.html`/`index.html` static fallbacks and answers 404
  // itself; that step is CLI emulation, so the deployed status is checked on the draft deploy
  // (docs/RELEASE.md §5 step 6). The client must still never receive the document.
  const sent = (path) => {
    const at = log.lastIndexOf(`: GET ${path}\n`);
    return Number(
      log.slice(at).match(/Response with status (\d{3})/)?.[1] ?? NaN,
    );
  };
  const withheld = async (path, status, leak) => {
    const res = await get(path);
    assert.equal(sent(path), status, path + " function status");
    assert.ok([status, 404].includes(res.status), path + " client status");
    if (leak) assert.doesNotMatch(res.body, leak, path);
  };
  await withheld(`/posts/${missing}`, 404);
  await withheld(`/job/${denied}`, 403, /Hidden job title/);
  await withheld(`/profile/${limited}`, 500);
  assert.equal((await get("/unknown-route")).status, 404, "no SPA fallback");
  console.log(
    "PASS function statuses: 404 missing, 403 denied visibility, 500 throttled; no SPA fallback",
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

// Executed inside the offline Next container's network namespace. No host ports.
import assert from "node:assert/strict";
import { get } from "node:https";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const ca = readFileSync("/probe/ca.pem");
const id = "424dc474-4537-4064-95d8-798dc2c80575";
const route = "/posts/" + id;
const title = "Local rollback check";
const sha = (data) => createHash("sha256").update(data).digest("hex");
async function read(path, headers = {}) {
  const start = performance.now();
  const req = get({
    hostname: "127.0.0.1",
    port: 8443,
    path,
    ca,
    agent: false,
    signal: AbortSignal.timeout(10000),
    headers: {
      "user-agent": "Twitterbot/1.0",
      cookie: "probe=no-forward",
      authorization: "Bearer synthetic",
      ...headers,
    },
  });
  const [res] = await once(req, "response");
  const ttfb = performance.now() - start;
  const parts = [];
  for await (const chunk of res) parts.push(chunk);
  return {
    status: res.statusCode,
    headers: res.headers,
    body: Buffer.concat(parts),
    ttfb,
  };
}
const mode = process.argv[2];
assert.ok(["next", "vite"].includes(mode));
for (let tries = 0; ; tries++) {
  try {
    const check = await read("/health");
    if (check.status === 200 && check.headers["x-proof-host"] === mode) break;
  } catch (error) {
    if (error.code !== "ECONNREFUSED") throw error;
  }
  assert.ok(tries < 80, "Switch did not reach " + mode);
  await delay(100);
}
if (mode === "vite") {
  const expected = JSON.parse(readFileSync("/probe/vite.json", "utf8"));
  for (const path of ["/", route, "/my-jobs/" + id]) {
    const res = await read(path);
    assert.equal(res.status, 200);
    assert.equal(sha(res.body), expected["/index.html"]);
  }
  for (const [path, digest] of Object.entries(expected)) {
    const res = await read(path.split("/").map(encodeURIComponent).join("/"));
    assert.equal(res.status, 200, path);
    assert.equal(sha(res.body), digest, path);
  }
  console.log(
    "PASS Vite deep links and byte checks for every snapshot file:",
    Object.keys(expected).length,
  );
} else {
  const requests = [];
  const fixture = createServer((req, res) => {
    requests.push({
      url: req.url,
      credentials: Boolean(req.headers.cookie || req.headers.authorization),
    });
    const post = req.url === "/api" + route;
    res.writeHead(
      post || req.url === "/api" + route + "/comments" ? 200 : 404,
      { "Content-Type": "application/json" },
    );
    res.end(
      JSON.stringify(
        post
          ? {
              id,
              title,
              content: "Local only",
              upvotes: 1,
              downvotes: 0,
              author: { firstName: "Sam", email: "private@example.invalid" },
            }
          : [],
      ),
    );
  });
  fixture.listen(3472, "127.0.0.1");
  await once(fixture, "listening");
  try {
    const health = await read("/health");
    assert.deepEqual(JSON.parse(health.body), { status: "ok" });
    assert.match(health.headers["cache-control"], /no-store/);
    const page = await read(route);
    const html = page.body.toString();
    assert.equal(page.status, 200);
    assert.match(html, /<h1[^>]*>Local rollback check<\/h1>/);
    assert.ok(
      html.includes(
        'rel="canonical" href="https://127.0.0.1:8443' + route + '"',
      ),
    );
    assert.doesNotMatch(html, /private@example|no-forward|synthetic/);
    assert.equal(page.headers["x-robots-tag"], "noindex, nofollow");
    assert.match(page.headers["cache-control"], /no-store/);
    // The community side column streams the anonymous showcase after the document: at most one
    // read of each feed per render, never cached across renders (revocation, #413 K5), plus the
    // per-job visibility proofs for the showcased jobs.
    const showcase = ["/api/posts/feed", "/api/jobpostings/feed"];
    const proof = (u) =>
      /^\/api\/jobPostings\/[0-9a-f-]{36}\/comments$/.test(u) &&
      u !== "/api" + route.replace("/job/", "/jobPostings/") + "/comments";
    const own = () =>
      requests.filter((r) => !showcase.includes(r.url) && !proof(r.url));
    assert.deepEqual(
      own().map((r) => r.url),
      ["/api" + route, "/api" + route + "/comments"],
    );
    const warm = [];
    for (let i = 0; i < 5; i++) {
      const sample = await read(route);
      assert.equal(sample.status, 200);
      assert.ok(sample.body.includes(title));
      warm.push(sample.ttfb);
    }
    assert.equal(own().length, 12);
    assert.ok(
      showcase.every((u) => requests.filter((r) => r.url === u).length <= 6),
      "At most one showcase read of each feed per render (6 renders)",
    );
    assert.ok(requests.every((r) => !r.credentials));
    console.log(
      "HTTPS guest document TTFB (ms): first",
      page.ttfb.toFixed(1),
      "warm median",
      warm.sort((a, b) => a - b)[2].toFixed(1),
    );
    const privatePage = await read("/my-jobs/" + id);
    assert.equal(privatePage.status, 200);
    assert.match(privatePage.body.toString(), /Project chat/);
    assert.equal(
      own().length,
      12,
      "Private shell performed an anonymous lookup",
    );
    for (const path of [
      "/unknown",
      "/posts/424dc474-4537-4064-95d8-798dc2c80576",
    ]) {
      const res = await read(path);
      assert.equal(res.status, 404, path);
      assert.ok(
        /<h1[^>]*>Page not found<\/h1>/.test(res.body.toString()),
        `Blank no-JS 404: ${path}`,
      );
    }
    const gone = await read(
      "/posts/424dc474-4537-4064-95d8-798dc2c80576?from=feed",
      { "user-agent": "Mozilla/5.0", accept: "text/html" },
    );
    assert.equal(gone.status, 404);
    assert.ok(gone.body.includes("Page not found"));
    assert.match(gone.headers["cache-control"], /no-store/);
    assert.equal(gone.headers["x-robots-tag"], "noindex, nofollow");
    const ordinary = await read("/posts/424dc474-4537-4064-95d8-798dc2c80576", {
      rsc: "0",
      accept: "text/html",
    });
    assert.equal(ordinary.status, 404);
    assert.ok(
      /<h1[^>]*>Page not found<\/h1>/.test(ordinary.body.toString()),
      "RSC: 0 is an HTML document",
    );
    const flight = await read(
      "/posts/424dc474-4537-4064-95d8-798dc2c80576?_rsc",
      {
        rsc: "1",
        accept: "text/x-component",
      },
    );
    assert.match(
      flight.headers["content-type"] ?? "",
      /text\/x-component/,
      JSON.stringify([flight.status, flight.headers]),
    );
    assert.ok(!flight.body.includes("<html"));
    console.log("DOCUMENT " + gone.body.toString("base64"));
    const assets = new Set(
      [
        ...html.matchAll(
          /(?:src|href)="(\/_next\/static\/[^"?]+)(?:\?[^"]*)?"/g,
        ),
      ].map((m) => m[1]),
    );
    assert.ok(
      [...assets].some((x) => x.endsWith(".js")) &&
        [...assets].some((x) => x.endsWith(".css")),
    );
    assets.add("/span/Brand-Lockup.svg");
    for (const path of assets) {
      const asset = await read(path);
      assert.equal(asset.status, 200, path);
      assert.equal(
        sha(asset.body),
        sha(
          readFileSync(
            path.startsWith("/span/")
              ? "/app/public" + path
              : path.replace("/_next/", "/app/.next/"),
          ),
        ),
        path,
      );
    }
    console.log(
      "PASS Next no-store health, public projection, private shell, true 404s, asset checksums:",
      assets.size,
    );
  } finally {
    fixture.close();
    fixture.closeAllConnections();
  }
}

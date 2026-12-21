// #413 J23: throttled and unavailable public documents answer 429/503 (502 for an unreadable
// answer) at the response boundary, with the API's Retry-After; other outcomes reach the render
// with the proxy's read handed over, so nothing is read twice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

// `server-only` throws outside a React Server build; the proxy bundle and the render have it.
const require = createRequire(import.meta.url);
const serverOnly = require.resolve("server-only");
require.cache[serverOnly] = {
  id: serverOnly,
  filename: serverOnly,
  loaded: true,
  exports: {},
} as NodeJS.Module;

const id = "424dc474-4537-4064-95d8-798dc2c80575";
const api = "http://127.0.0.1:3472";
type Answer = {
  status: number;
  body?: string;
  headers?: Record<string, string>;
};
let answer: (path: string) => Answer | "drop" = () => ({ status: 200 });
let reads: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const path = new URL(String(input)).pathname;
  reads.push(path);
  const a = answer(path);
  if (a === "drop") throw new TypeError("connection reset");
  return new Response(a.body ?? (path.endsWith("/comments") ? "[]" : "{}"), {
    status: a.status,
    headers: { "Content-Type": "application/json", ...a.headers },
  });
}) as typeof fetch;

async function request(path: string, headers: Record<string, string> = {}) {
  process.env.SERVER_API_URL = api;
  const { proxy } = await import("../src/proxy");
  const { NextRequest } = await import("next/server");
  reads = [];
  return proxy(
    new NextRequest(new URL(path, "https://site.example.invalid"), { headers }),
  );
}

test("throttled, unavailable and unreadable reads are 429 (with Retry-After), 503 and 502", async () => {
  const cases: [Answer | "drop", number, string | null][] = [
    [{ status: 429, headers: { "Retry-After": "17" } }, 429, "17"],
    [{ status: 429 }, 429, null],
    [{ status: 429, headers: { "Retry-After": "soon" } }, 429, null],
    [{ status: 503, headers: { "Retry-After": "30" } }, 503, "30"],
    [{ status: 500, headers: { "Retry-After": "30" } }, 503, null],
    ["drop", 503, null],
    [{ status: 200, body: "{not json" }, 502, null],
  ];
  for (const doc of ["/posts/", "/feed/", "/job/", "/jobs/", "/profile/"])
    for (const [upstream, status, retry] of cases) {
      answer = () => upstream;
      const res = await request(doc + id);
      const label = `${doc} ${JSON.stringify(upstream)}`;
      assert.equal(res.status, status, label);
      assert.equal(res.headers.get("retry-after"), retry, label);
      assert.match(res.headers.get("cache-control") ?? "", /no-store/, label);
      assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
      assert.match(res.headers.get("content-type") ?? "", /text\/html/);
      const html = await res.text();
      assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
      assert.match(html, new RegExp(`href="${doc}${id}"`), "retry link");
    }
  // The visibility check counts too: a throttled comment read is a 429 for the document.
  answer = (path) =>
    path.endsWith("/comments")
      ? { status: 429, headers: { "Retry-After": "5" } }
      : {
          status: 200,
          body: JSON.stringify({
            id,
            title: "Build oak bookshelves",
            content: "Two oak units.",
            author: { id, firstName: "Amr", lastName: "Salem" },
            budget: 850,
            area: "Maadi, Cairo",
          }),
        };
  const checked = await request("/job/" + id);
  assert.equal(checked.status, 429);
  assert.equal(checked.headers.get("retry-after"), "5");
});

test("ok, missing and denied reads continue to the render with the read handed over once", async () => {
  const { handoffHeader } =
    await import("../src/server/public-content/handoff");
  for (const status of [404, 403, 401]) {
    answer = () => ({ status });
    const res = await request("/posts/" + id);
    assert.equal(res.status, 200, String(status));
    assert.equal(res.headers.get("x-middleware-next"), "1");
    const token = res.headers.get("x-middleware-request-" + handoffHeader);
    assert.ok(token, "the render receives the proxy's read");
    // The post and its visibility check start together (one round trip on success), so a
    // failed post read is accompanied by one anonymous comment read; neither is repeated.
    assert.deepEqual(reads.sort(), [
      "/api/posts/" + id,
      "/api/posts/" + id + "/comments",
    ]);
  }
  // A client cannot supply its own hand-off: the header is replaced or removed.
  answer = () => ({ status: 404 });
  const forged = await request("/posts/" + id, { [handoffHeader]: "forged" });
  assert.notEqual(
    forged.headers.get("x-middleware-request-" + handoffHeader),
    "forged",
  );
  const prefetch = await request("/posts/" + id, {
    [handoffHeader]: "forged",
    "next-router-prefetch": "1",
  });
  assert.deepEqual(reads, [], "prefetches are not read by the proxy");
  assert.equal(
    prefetch.headers.get("x-middleware-request-" + handoffHeader),
    null,
  );
  assert.ok(
    !(prefetch.headers.get("x-middleware-override-headers") ?? "")
      .split(",")
      .includes(handoffHeader),
    "the forged header is removed from the request",
  );
});

test("other routes, malformed IDs and a proxy without runtime settings are left to the render", async () => {
  answer = () => ({ status: 429 });
  for (const path of [
    "/home",
    "/jobs",
    "/posts/create",
    "/posts/not-an-id",
    `/posts/${id}/edit`,
    `/job/${id}/applications`,
    "/search/jobs?query=oak",
  ]) {
    const res = await request(path);
    assert.notEqual(res.status, 429, path);
    assert.deepEqual(reads, [], path);
  }
  delete process.env.SERVER_API_URL;
  const { proxy } = await import("../src/proxy");
  const { NextRequest } = await import("next/server");
  reads = [];
  const res = await proxy(
    new NextRequest(new URL("/posts/" + id, "https://site.example.invalid")),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(reads, []);
});

test("Retry-After is passed on only when it is a sane delay or near HTTP date", async () => {
  const { retryAfter } = await import("../src/contracts/public-status");
  const now = Date.parse("2026-12-21T10:00:00Z");
  assert.equal(retryAfter("17", now), "17");
  assert.equal(retryAfter(" 0 ", now), "0");
  assert.equal(retryAfter("86400", now), "86400");
  assert.equal(retryAfter("86401", now), null);
  assert.equal(retryAfter("-1", now), null);
  assert.equal(retryAfter("1.5", now), null);
  assert.equal(retryAfter("soon\r\nSet-Cookie: x", now), null);
  assert.equal(retryAfter(null, now), null);
  assert.equal(
    retryAfter("Mon, 21 Dec 2026 10:05:00 GMT", now),
    "Mon, 21 Dec 2026 10:05:00 GMT",
  );
  assert.equal(retryAfter("Tue, 21 Dec 2027 10:05:00 GMT", now), null);
  assert.equal(retryAfter("2026-12-21T10:05:00Z", now), null);
});

// J28 search reach and validation; J6 recent searches per owner.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as apiModule from "../src/browser/api";
import * as profiles from "../src/browser/profiles";
import * as contract from "../src/contracts/profile";

// New modules and exports load lazily so each regression fails on its own assertion.
type Recent = typeof import("../src/browser/recent-searches");
const recentModule = import("../src/browser/recent-searches").catch(
  () => ({}) as Recent,
);
const { apiRequest } = apiModule;
const apiPath = (p: string) => apiModule.apiPath(p);
const searchQuery = (q: string) => contract.searchQuery(q);
const searchable = (q: string) => contract.searchable(q);

const api = "http://127.0.0.1:3472";
const id = (n: number) =>
  "8f5a6c1e-1b2c-4d3e-8f90-" + String(n).padStart(12, "0");
function capture(rows: unknown[]) {
  const urls: URL[] = [];
  const send = async (req: Request) => {
    urls.push(new URL(req.url));
    return new Response(JSON.stringify(rows), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { urls, send };
}

test("J28: every category asks for the API maximum (100) and keeps item 100", async () => {
  const people = Array.from({ length: 100 }, (_, i) => ({
    id: id(i + 1),
    firstName: "Person",
    lastName: String(i + 1),
  }));
  const { urls, send } = capture(people);
  const rows = await profiles.searchPeople(null, api, "oak", send);
  assert.equal(rows.length, 100);
  assert.equal(rows[20].name, "Person 21");
  assert.equal(rows[99].name, "Person 100");
  await profiles.searchPosts(null, api, "oak", send);
  await profiles.searchJobs(
    null,
    api,
    {
      query: "oak",
      area: "Maadi",
      minBudget: "10",
      maxBudget: "90",
      isRemote: true,
    },
    send,
  );
  for (const u of urls) assert.equal(u.searchParams.get("limit"), "100");
  // Job filters are preserved alongside the larger limit.
  assert.equal(
    urls[2].search,
    "?query=oak&limit=100&isRemote=true&area=Maadi&minBudget=10&maxBudget=90",
  );
});

test("J28: query data is validated separately from the path (oak..wood, Unicode)", async () => {
  for (const q of ["oak..wood", "../etc", "خشب البلوط", "a/b?c#d", "100%"]) {
    const { urls, send } = capture([]);
    await profiles.searchPosts(null, api, q, send);
    await profiles.searchPeople(null, api, q, send);
    await profiles.searchJobs(
      null,
      api,
      { query: q, area: "", minBudget: "", maxBudget: "", isRemote: false },
      send,
    );
    assert.equal(urls.length, 3, q);
    for (const u of urls) {
      assert.equal(u.searchParams.get("query"), q);
      assert.match(u.pathname, /^\/api\/search\/(posts|users|jobs)$/);
    }
  }
});

test("J28: the path itself still rejects traversal, empty segments and fragments", async () => {
  for (const bad of [
    "/api/../admin",
    "/api/%2e%2e/admin",
    "/api//search",
    "/api/search/./posts",
    "/apix/search",
    "/api/a%2fb",
    "/api/search?q=a#frag",
    "/api/search?q=a b",
    "/api/a%zz",
  ])
    assert.equal(apiPath(bad), false, bad);
  for (const ok of [
    "/api/search/posts?query=oak..wood&limit=100",
    "/api/profiles/" + id(1) + "/posts/paged?page=1&pageSize=10",
    "/api/jobs/offers/" + id(2) + "/status",
    "/api/profiles",
  ])
    assert.equal(apiPath(ok), true, ok);
  await assert.rejects(
    apiRequest(null, api, "GET", "/api/../x", { send: () => assert.fail() }),
    /Unexpected API path/,
  );
});

test("API path boundaries keep RFC 3986 segment characters without decoding twice", () => {
  for (const [path, expected] of [
    ["/api/", false],
    ["/api/a/", false],
    ["/api/a\n", false],
    ["/api/é", false],
    ["/api/a%5cb", false],
    ["/api/a%252Fb", true],
    ["/api/Az09-._~!$&'()*+,;=:@", true],
    ["/api/%C3%A9?", true],
  ] as const)
    assert.equal(apiPath(path), expected, JSON.stringify(path));
});

test("J28: 2–200 characters, checked before any request", async () => {
  assert.equal(searchable(searchQuery("x")), false);
  assert.equal(searchable(searchQuery("  x  ")), false);
  assert.equal(searchable(searchQuery("ox")), true);
  assert.equal(searchQuery("a".repeat(250)).length, 200);
  assert.equal(searchable(searchQuery("a".repeat(250))), true);
  // A surrogate pair is never split at the 200 boundary.
  const emoji = "a".repeat(199) + "😀";
  assert.equal(searchQuery(emoji), "a".repeat(199));
  for (const q of ["x", " ", ""]) {
    let sent = 0;
    const send = async () => {
      sent++;
      return new Response("[]");
    };
    await assert.rejects(profiles.searchPosts(null, api, q, send));
    await assert.rejects(profiles.searchPeople(null, api, q, send));
    await assert.rejects(
      profiles.searchJobs(
        null,
        api,
        { query: q, area: "", minBudget: "", maxBudget: "", isRemote: false },
        send,
      ),
    );
    assert.equal(sent, 0, JSON.stringify(q));
  }
});

function memoryStore(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

test("J6: five most recent typed searches per owner, deduplicated, with replay", async () => {
  const recent = await recentModule;
  const store = memoryStore({
    // The legacy client's shared key is never imported.
    recentSearches: JSON.stringify([{ term: "legacy secret", type: "posts" }]),
  });
  const alice = "member:alice";
  assert.deepEqual(recent.readRecent(store, alice), []);
  for (const term of ["oak", "walnut", "pine", "teak", "ash", "elm"])
    recent.saveRecent(store, alice, { term, kind: "p" });
  recent.saveRecent(store, alice, { term: "  Oak  ", kind: "p" });
  recent.saveRecent(store, alice, { term: "oak", kind: "u" });
  const list = recent.readRecent(store, alice);
  assert.equal(list.length, 5);
  assert.deepEqual(list.slice(0, 2), [
    { term: "oak", kind: "u" },
    { term: "Oak", kind: "p" },
  ]);
  assert.ok(!list.some((r) => r.term === "walnut"));
  // Invalid entries are never recorded.
  recent.saveRecent(store, alice, { term: "x", kind: "p" });
  assert.equal(recent.readRecent(store, alice)[0].term, "oak");
  // Owners are isolated and the key is versioned.
  assert.deepEqual(recent.readRecent(store, "member:bob"), []);
  assert.deepEqual(recent.readRecent(store, "guest"), []);
  recent.saveRecent(store, "guest", { term: "chairs", kind: "jobs" });
  assert.deepEqual(recent.readRecent(store, "guest"), [
    { term: "chairs", kind: "jobs" },
  ]);
  assert.ok(store.data.has("eb.search.recent.v1:member:alice"));
  assert.ok(store.data.has("eb.search.recent.v1:guest"));
  // Tampered storage is ignored, not trusted.
  store.setItem(
    recent.recentKey("member:bob"),
    '[{"term":"x","kind":"p"},{"term":"ok","kind":"zz"},{"term":"fine","kind":"u"}]',
  );
  assert.deepEqual(recent.readRecent(store, "member:bob"), [
    { term: "fine", kind: "u" },
  ]);
  recent.clearRecent(store, alice);
  assert.deepEqual(recent.readRecent(store, alice), []);
  assert.equal(
    recent.searchHref(
      "jobs",
      "oak & pine",
      new URLSearchParams({ isRemote: "true" }),
    ),
    "/search/jobs?query=oak+%26+pine&isRemote=true",
  );
});

test("J6: the history owner follows identity: member UID, guest, or none while checking", async () => {
  const recent = await recentModule;
  const session = { uid: "abc" };
  assert.equal(recent.recentOwner({ kind: "ready", session }), "member:abc");
  assert.equal(recent.recentOwner({ kind: "guest" }), "guest");
  assert.equal(recent.recentOwner({ kind: "checking" }), null);
  assert.equal(recent.recentOwner({ kind: "onboarding", session }), null);
});

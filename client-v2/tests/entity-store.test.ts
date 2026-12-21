// J10/J13: one viewer-scoped cache for feeds, entities and detail snapshots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionOwner } from "../src/browser/session";
import { ApiFailure } from "../src/browser/api";
import type { FeedPost } from "../src/contracts/post";
import type { Cursor } from "../src/browser/posts";

type StoreModule = typeof import("../src/browser/entity-store");
async function load(): Promise<StoreModule | null> {
  try {
    return await import("../src/browser/entity-store");
  } catch {
    return null;
  }
}
const id = (n: number) => `424dc474-4537-4064-95d8-798dc2c8057${n}`;
const post = (n: number, extra: Partial<FeedPost> = {}): FeedPost => ({
  id: id(n),
  title: "Question " + n,
  content: "Body",
  author: {
    name: "A",
    initials: "A",
    profileId: null,
    handle: null,
    jobTitle: "",
  },
  createdAt: null,
  editedAt: null,
  upvotes: 0,
  downvotes: 0,
  replies: 0,
  vote: null,
  tags: [],
  media: [],
  ...extra,
});
const cursor = (page: number): Cursor => ({
  page,
  after: page,
  lastIdCursor: id(page),
  embedding: null,
});
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const ids = (m: StoreModule, s: ReturnType<StoreModule["createEntityStore"]>) =>
  s.getState().feeds.post.ids.map((x) => s.get("post", x)?.title);

test("an append held past unmount lands with every survivor in order, its cursor, no duplicates and no resurrection", async () => {
  const m = await load();
  assert.ok(m, "no viewer-scoped entity store");
  if (!m) return;
  const store = m.createEntityStore();
  const release = store.acquire("post");
  const requested: (Cursor | null)[] = [];
  await store.loadMore("post", async (c) => {
    requested.push(c);
    return { rows: [post(1), post(2), post(3)], cursor: cursor(2) };
  });
  const held = deferred<{ rows: FeedPost[]; cursor: Cursor | null }>();
  const append = store.loadMore("post", (c) => {
    requested.push(c);
    return held.promise;
  });
  // A second trigger (auto paging plus the button) shares the request.
  assert.equal(
    store.loadMore("post", () => held.promise),
    append,
  );
  store.setScroll("post", 640);
  release();
  // On the detail page: an upvote is confirmed, a question is deleted.
  store.put("post", post(1, { upvotes: 4, vote: "up", replies: 1 }));
  store.remove("post", id(2));
  held.resolve({
    rows: [post(4), post(2), post(1), post(3), post(5)],
    cursor: cursor(3),
  });
  await append;
  const back = store.acquire("post");
  const feed = store.getState().feeds.post;
  assert.deepEqual(ids(m, store), [
    "Question 1",
    "Question 3",
    "Question 4",
    "Question 5",
  ]);
  assert.deepEqual(feed.cursor, cursor(3));
  assert.equal(feed.scroll, 640);
  assert.equal(feed.status, "idle");
  assert.deepEqual(requested, [null, cursor(2)]);
  // The page was requested before the vote, so its older copy never wins.
  assert.equal(store.get("post", id(1))?.upvotes, 4);
  assert.equal(store.get("post", id(1))?.vote, "up");
  assert.equal(store.get("post", id(1))?.replies, 1);
  assert.equal(store.get("post", id(2)), undefined);
  back();
});

test("optimistic writes roll back on failure but never undo a newer result", async () => {
  const m = await load();
  if (!m) return assert.fail("no viewer-scoped entity store");
  const store = m.createEntityStore();
  store.put("post", post(1));
  const undo = store.patch("post", id(1), (p) => ({ ...p, upvotes: 1 }));
  assert.equal(store.get("post", id(1))?.upvotes, 1);
  undo();
  assert.equal(store.get("post", id(1))?.upvotes, 0, "failed vote rolls back");
  const late = store.patch("post", id(1), (p) => ({ ...p, upvotes: 1 }));
  store.put("post", post(1, { upvotes: 7 }));
  late();
  assert.equal(store.get("post", id(1))?.upvotes, 7, "conflicting result wins");
});

test("one shared, retryable read per resource; missing or denied overrides stale rows", async () => {
  const m = await load();
  if (!m) return assert.fail("no viewer-scoped entity store");
  const store = m.createEntityStore();
  await store.loadMore("post", async () => ({
    rows: [post(1), post(2)],
    cursor: null,
  }));
  let calls = 0;
  let outcome: "fail" | "ok" | "missing" = "fail";
  const read = () =>
    store.read("post", id(1), async () => {
      calls++;
      if (outcome === "fail") throw new ApiFailure("unavailable");
      if (outcome === "missing") throw new ApiFailure("missing");
      return post(1, { upvotes: 2 });
    });
  const a = read();
  assert.equal(read(), a, "concurrent readers share one request");
  await a;
  assert.equal(calls, 1);
  assert.deepEqual(store.snapshot("post", id(1)), {
    status: "failed",
    failure: "unavailable",
  });
  outcome = "ok";
  await read();
  assert.deepEqual(store.snapshot("post", id(1)), { status: "ready" });
  assert.equal(store.get("post", id(1))?.upvotes, 2);
  outcome = "missing";
  await read();
  assert.deepEqual(store.snapshot("post", id(1)), { status: "missing" });
  assert.deepEqual(ids(m, store), ["Question 2"]);
  assert.equal(calls, 3);
});

test("stores are per session generation and guest view; a disposed store ignores late pages", async () => {
  const m = await load();
  if (!m) return assert.fail("no viewer-scoped entity store");
  const owner = new SessionOwner();
  const user = {
    uid: "same",
    email: "a@example.invalid",
    emailVerified: true,
    getIdToken: async () => "t",
  };
  const guest = m.entityStore(null);
  assert.equal(m.entityStore(null), guest);
  const first = owner.begin(user);
  const a = m.entityStore(first);
  assert.notEqual(a, guest);
  const held = deferred<{ rows: FeedPost[]; cursor: Cursor | null }>();
  const pending = a.loadMore("post", () => held.promise);
  // A fresh login with the same UID is a new generation with an empty cache.
  const second = owner.begin(user);
  const b = m.entityStore(second);
  assert.notEqual(b, a);
  assert.ok(a.signal.aborted);
  held.resolve({ rows: [post(1)], cursor: null });
  await pending;
  assert.equal(a.get("post", id(1)), undefined);
  assert.deepEqual(b.getState().feeds.post.ids, []);
  owner.clear();
  assert.notEqual(m.entityStore(null), b, "logout leaves no member cache");
});

test("an unused warm feed expires after five minutes; a failed page can be retried", async () => {
  const m = await load();
  if (!m) return assert.fail("no viewer-scoped entity store");
  let now = 1_000_000;
  const store = m.createEntityStore(() => now);
  const release = store.acquire("post");
  await store.loadMore("post", async () => {
    throw new ApiFailure("unavailable");
  });
  assert.equal(store.getState().feeds.post.status, "error");
  await store.loadMore("post", async () => ({
    rows: [post(1)],
    cursor: null,
  }));
  assert.equal(store.getState().feeds.post.status, "done");
  release();
  now += m.warmFor - 1;
  store.acquire("post")();
  assert.deepEqual(store.getState().feeds.post.ids, [id(1)]);
  now += m.warmFor + 1;
  store.acquire("post");
  assert.deepEqual(store.getState().feeds.post.ids, []);
  assert.equal(store.getState().feeds.post.started, false);
});

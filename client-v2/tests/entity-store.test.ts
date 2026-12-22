// J10/J13/K3: one viewer-scoped cache for feeds, entities and detail snapshots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionOwner } from "../src/browser/session";
import { ApiFailure } from "../src/browser/api";
import { createEntityStore } from "../src/browser/entity-store";
import { countReplies, voteJobPosting } from "../src/features/posts/mutations";
import type { FeedPost } from "../src/contracts/post";
import type { JobPosting } from "../src/contracts/job";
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
const job = (extra: Partial<JobPosting> = {}): JobPosting => ({
  id: id(2),
  title: "Build oak shelves",
  content: "Two units",
  author: post(0).author,
  createdAt: null,
  editedAt: null,
  budget: 850,
  area: "Cairo",
  areaValue: "Cairo",
  applied: false,
  vote: null,
  media: [],
  upvotes: 0,
  downvotes: 0,
  comments: 0,
  tags: [],
  ...extra,
});
const pick = (p: FeedPost | undefined) => ({
  upvotes: p?.upvotes,
  vote: p?.vote,
  replies: p?.replies,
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

test("entity IDs do not collide with inherited object names", () => {
  const store = createEntityStore();
  const row = post(1, { id: "toString" });
  assert.equal(store.get("post", row.id), undefined);
  store.put("post", row);
  assert.deepEqual(store.get("post", row.id), row);
  store.remove("post", row.id);
  assert.equal(store.get("post", row.id), undefined);
});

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
  const up = { type: "vote", direction: "up" } as const;
  const undo = store.optimistic("post", id(1), up);
  assert.equal(store.get("post", id(1))?.upvotes, 1);
  undo();
  assert.equal(store.get("post", id(1))?.upvotes, 0, "failed vote rolls back");
  const late = store.optimistic("post", id(1), up);
  store.put("post", post(1, { upvotes: 7 }));
  late();
  assert.equal(store.get("post", id(1))?.upvotes, 7, "conflicting result wins");
});

test("K3: a rollback rebases: the failed vote reverts, a reply count and an older read are kept", () => {
  const store = createEntityStore();
  store.put("post", post(1));
  const undo = store.optimistic("post", id(1), {
    type: "vote",
    direction: "up",
  });
  // A page requested before the vote answers late: it becomes the base under the vote.
  const page = store.begin("post");
  store.adjust("post", id(1), { type: "replies", delta: 1 });
  assert.deepEqual(pick(store.get("post", id(1))), {
    upvotes: 1,
    vote: "up",
    replies: 1,
  });
  undo();
  assert.deepEqual(
    pick(store.get("post", id(1))),
    { upvotes: 0, vote: null, replies: 1 },
    "the vote is reverted and the confirmed reply count is kept",
  );
  // That older page cannot replace the newer reply count.
  page([post(1, { upvotes: 5 })]);
  assert.equal(store.get("post", id(1))?.replies, 1);
  assert.equal(store.get("post", id(1))?.upvotes, 0);
  // A read requested after both writes is the server's answer.
  store.put("post", post(1, { upvotes: 5, replies: 2 }));
  assert.deepEqual(pick(store.get("post", id(1))), {
    upvotes: 5,
    vote: null,
    replies: 2,
  });
});

test("K3: a read requested before a pending vote rebases the vote onto the newer base", () => {
  const store = createEntityStore();
  store.put("post", post(1, { upvotes: 2 }));
  const read = store.begin("post");
  const undo = store.optimistic("post", id(1), {
    type: "vote",
    direction: "up",
  });
  read([post(1, { upvotes: 9 })]);
  assert.equal(
    store.get("post", id(1))?.upvotes,
    10,
    "vote kept over the read",
  );
  undo();
  assert.equal(store.get("post", id(1))?.upvotes, 9, "only the vote reverts");
});

test("K3: confirmed changes to an entity this viewer never loaded are not failures", () => {
  const store = createEntityStore();
  assert.doesNotThrow(() => {
    countReplies(store, "post", id(1), 1);
    countReplies(store, "job", id(2), 1);
  });
  assert.equal(store.get("post", id(1)), undefined);
  assert.equal(store.get("job", id(2)), undefined);
});

test("K3: a failed job vote after a reply-count update ends with the vote reverted and the count kept", async () => {
  const store = createEntityStore();
  store.put("job", job());
  const owner = new SessionOwner();
  const session = owner.begin({
    uid: "u",
    email: "u@example.invalid",
    emailVerified: true,
    getIdToken: async () => "t",
  });
  const answer = deferred<Response>();
  const fetched = globalThis.fetch;
  globalThis.fetch = (() => answer.promise) as typeof fetch;
  try {
    const voting = voteJobPosting(
      store,
      session,
      "https://api.example.invalid",
      job(),
      "up",
    );
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(store.get("job", id(2))?.upvotes, 1, "optimistic vote shown");
    // While the vote is in flight a question is posted on the detail page.
    countReplies(store, "job", id(2), 1);
    answer.resolve(new Response("{}", { status: 409 }));
    await assert.rejects(voting);
  } finally {
    globalThis.fetch = fetched;
  }
  const after = store.get("job", id(2));
  assert.deepEqual(
    { upvotes: after?.upvotes, vote: after?.vote, comments: after?.comments },
    { upvotes: 0, vote: null, comments: 1 },
  );
});

test("K3: an application keeps a vote and count that changed meanwhile", () => {
  const store = createEntityStore();
  store.put("job", job());
  store.optimistic("job", id(2), { type: "vote", direction: "up" });
  countReplies(store, "job", id(2), 1);
  store.adjust("job", id(2), { type: "applied" });
  const after = store.get("job", id(2));
  assert.deepEqual(
    [after?.applied, after?.upvotes, after?.vote, after?.comments],
    [true, 1, "up", 1],
  );
});

test("evict withholds a revoked entity from every list in one operation until a later read proves it", async () => {
  const store = createEntityStore();
  await store.loadMore("job", async () => ({
    rows: [job(), job({ id: id(3) })],
    cursor: cursor(2),
  }));
  const before = store.begin("job");
  const held = deferred<{ rows: JobPosting[]; cursor: Cursor | null }>();
  const page = store.loadMore("job", () => held.promise);
  store.evict("job", id(2));
  assert.equal(store.get("job", id(2)), undefined);
  assert.deepEqual(store.getState().feeds.job.ids, [id(3)]);
  assert.deepEqual(store.snapshot("job", id(2)), { status: "denied" });
  // Responses requested before the revocation never show it again.
  before([job()]);
  held.resolve({ rows: [job(), job({ id: id(4) })], cursor: null });
  await page;
  assert.equal(store.get("job", id(2)), undefined);
  assert.deepEqual(store.getState().feeds.job.ids, [id(3), id(4)]);
  // Lists and search can include hidden content: even one requested later proves nothing.
  store.begin("job")([job()]);
  store.put("job", job());
  assert.equal(store.get("job", id(2)), undefined);
  // This viewer's own read requested afterwards proves it visible and restores it.
  await store.read("job", id(2), async () => job({ upvotes: 3 }));
  assert.equal(store.get("job", id(2))?.upvotes, 3);
  assert.deepEqual(store.snapshot("job", id(2)), { status: "ready" });
  // So does an explicit visibility proof.
  store.evict("job", id(2));
  store.admit("job", job({ upvotes: 4 }));
  assert.equal(store.get("job", id(2))?.upvotes, 4);
  // A deletion is permanent.
  store.remove("job", id(2));
  await store.read("job", id(2), async () => job());
  assert.equal(store.get("job", id(2)), undefined);
  assert.deepEqual(store.snapshot("job", id(2)), { status: "missing" });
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

test("a store bound to a session generation ignores late pages, reads and writes once it ends", async () => {
  const owner = new SessionOwner();
  const user = {
    uid: "same",
    email: "a@example.invalid",
    emailVerified: true,
    getIdToken: async () => "t",
  };
  const first = owner.begin(user);
  const a = createEntityStore({ signal: first.signal });
  const held = deferred<{ rows: FeedPost[]; cursor: Cursor | null }>();
  const pending = a.loadMore("post", () => held.promise);
  const read = deferred<FeedPost>();
  const reading = a.read("post", id(2), () => read.promise);
  // A fresh login with the same UID is a new generation with its own empty store.
  const b = createEntityStore({ signal: owner.begin(user).signal });
  assert.ok(first.signal.aborted);
  held.resolve({ rows: [post(1)], cursor: null });
  read.resolve(post(2));
  await Promise.all([pending, reading]);
  a.put("post", post(3));
  for (const n of [1, 2, 3]) assert.equal(a.get("post", id(n)), undefined);
  assert.deepEqual(a.getState().feeds.post.ids, []);
  assert.deepEqual(b.getState().feeds.post.ids, []);
  for (const n of [1, 2, 3]) assert.equal(b.get("post", id(n)), undefined);
});

test("an unused warm feed expires after five minutes; a failed page can be retried", async () => {
  const m = await load();
  if (!m) return assert.fail("no viewer-scoped entity store");
  let now = 1_000_000;
  const store = m.createEntityStore({ now: () => now });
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

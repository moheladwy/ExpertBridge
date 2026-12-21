// J16: shared draft helper — versioned, owner-scoped, 24-hour expiry, honest save feedback.
import { test } from "node:test";
import assert from "node:assert/strict";

const isText = (x: unknown): x is string => typeof x === "string";

test("drafts stay in memory by default and are scoped to one owner (J16)", async () => {
  const { draftStore, memoryBackend, draftKey } =
    await import("../src/browser/drafts");
  const memory = memoryBackend();
  const a = draftStore({
    owner: "uid-a",
    name: "comment:p1",
    memory,
    validate: isText,
  });
  assert.equal(a.save("unsent answer"), "memory");
  assert.equal(a.read(), "unsent answer");
  assert.equal(a.key, draftKey("uid-a", "comment:p1"));
  assert.match(a.key, /^eb2:draft:v1:uid-a:comment:p1$/);
  const b = draftStore({
    owner: "uid-b",
    name: "comment:p1",
    memory,
    validate: isText,
  });
  assert.equal(b.read(), null, "another owner never sees the draft");
  a.discard();
  assert.equal(a.read(), null, "explicit discard and post-submit cleanup");
});

test("drafts expire after 24 hours and other versions are dropped (J16)", async () => {
  const { draftStore, memoryBackend, draftTtl, draftKey } =
    await import("../src/browser/drafts");
  assert.equal(draftTtl, 24 * 60 * 60 * 1000);
  const memory = memoryBackend();
  let now = 1_000_000;
  const store = draftStore({
    owner: "uid",
    name: "post",
    memory,
    persist: memoryBackend(),
    validate: isText,
    now: () => now,
  });
  assert.equal(store.save("draft"), "saved");
  now += draftTtl - 1;
  assert.equal(store.read(), "draft");
  now += 1;
  assert.equal(store.read(), null, "expired exactly at 24 hours");
  // A record from another version under the current key, or a malformed one, is removed.
  const persist = memoryBackend();
  const versioned = draftStore({
    owner: "uid",
    name: "job",
    memory,
    persist,
    validate: isText,
    now: () => now,
  });
  persist.setItem(
    draftKey("uid", "job"),
    JSON.stringify({ v: 0, at: now, value: "old" }),
  );
  assert.equal(versioned.read(), null);
  assert.equal(persist.getItem(draftKey("uid", "job")), null);
  persist.setItem(draftKey("uid", "job"), "{not json");
  assert.equal(versioned.read(), null);
  persist.setItem(
    draftKey("uid", "job"),
    JSON.stringify({ v: 1, at: now, value: 42 }),
  );
  assert.equal(versioned.read(), null, "a value of the wrong shape is dropped");
});

test("unavailable storage falls back to memory, then reports failure, never a false save (J16)", async () => {
  const { draftStore, memoryBackend } = await import("../src/browser/drafts");
  const full = {
    ...memoryBackend(),
    getItem: () => null,
    setItem: () => {
      throw new DOMException("quota", "QuotaExceededError");
    },
  };
  const memory = memoryBackend();
  const store = draftStore({
    owner: "u",
    name: "n",
    memory,
    persist: full,
    validate: isText,
  });
  assert.equal(store.save("text"), "memory", "kept in this tab only");
  assert.equal(store.read(), "text");
  const blocked = {
    ...memoryBackend(),
    setItem: () => {
      throw new Error("SecurityError");
    },
    getItem: () => {
      throw new Error("SecurityError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    },
  };
  const nowhere = draftStore({
    owner: "u",
    name: "n",
    memory: blocked,
    validate: isText,
  });
  assert.equal(nowhere.save("text"), "failed");
  assert.equal(nowhere.read(), null);
  nowhere.discard();
});

test("sweeping removes expired and old-version v2 drafts but never legacy keys (J16)", async () => {
  const { sweepDrafts, memoryBackend, draftKey, draftTtl } =
    await import("../src/browser/drafts");
  const storage = memoryBackend();
  const now = 5_000_000_000;
  storage.setItem("draft", "legacy-unowned-sentinel");
  storage.setItem(
    draftKey("a", "fresh"),
    JSON.stringify({ v: 1, at: now, value: "x" }),
  );
  storage.setItem(
    draftKey("a", "stale"),
    JSON.stringify({ v: 1, at: now - draftTtl, value: "x" }),
  );
  storage.setItem(
    "eb2:draft:v0:a:old",
    JSON.stringify({ v: 0, at: now, value: "x" }),
  );
  storage.setItem(
    draftKey("b", "future"),
    JSON.stringify({ v: 1, at: now + 1, value: "x" }),
  );
  assert.equal(sweepDrafts(storage, { now: () => now }), 3);
  assert.equal(storage.getItem("draft"), "legacy-unowned-sentinel");
  assert.ok(storage.getItem(draftKey("a", "fresh")));
  assert.equal(storage.length, 2);
  assert.equal(sweepDrafts(null), 0);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { SessionOwner } from "../src/browser/session";
const id = "424dc474-4537-4064-95d8-798dc2c80575";
const chatId = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
const job = {
  id,
  chatId,
  authorId: "hirer",
  workerId: "worker",
  title: "Build oak bookshelves",
  status: "Accepted",
  area: "Maadi",
  actualCost: 850,
  author: { email: "hidden" },
};
const origin = "https://w1.example.invalid";
const user = {
  uid: "one",
  email: "one@example.invalid",
  emailVerified: true,
  getIdToken: async (force?: boolean) => (force ? "fresh" : "initial"),
};
test("project data belongs only to a participant, same-argument reads share one request and logout clears cached data", async () => {
  assert.ok(existsSync("src/browser/project-store.ts"), "no project store");
  const { projectStore } = await import("../src/browser/project-store");
  const owner = new SessionOwner();
  const a = owner.begin(user);
  let calls = 0;
  const api = projectStore(a, origin, "worker", async (r) => {
    assert.equal(r.url, origin + "/api/jobs/" + id);
    assert.equal(r.headers.get("authorization"), "Bearer initial");
    calls++;
    return Response.json(job);
  });
  try {
    const [one, two] = await Promise.all([api.load(id), api.load(id)]);
    assert.equal(calls, 1);
    assert.deepEqual(one, two);
    assert.equal(one.kind, "ready");
    if (one.kind === "ready") {
      assert.equal(one.chatId, chatId);
      assert.equal(one.role, "Worker");
    }
    assert.ok(!JSON.stringify(api.store.getState()).includes("hidden"));
    const b = owner.begin(user);
    assert.ok(!JSON.stringify(api.store.getState()).includes(job.title));
    assert.notEqual(b.key, a.key);
    const outsider = projectStore(b, origin, "outsider", async () =>
      Response.json(job),
    );
    assert.deepEqual(await outsider.load(id), { kind: "denied" });
  } finally {
    owner.clear();
  }
});
const first = {
  chatId,
  id: "m1",
  senderId: "hirer",
  content: "Monday at 10?",
  createdAt: "2026-01-01T10:00:00Z",
};
test("messages load over REST at once, reconcile pushes with history by ID, and stop on switch", async () => {
  assert.ok(existsSync("src/browser/chat.ts"), "no chat owner");
  const { openChat } = await import("../src/browser/chat");
  const owner = new SessionOwner();
  const calls: Request[] = [];
  let stopped = 0;
  let ready!: () => Promise<void>,
    receive!: (v: unknown) => void,
    disconnect!: () => void;
  let visible: string[] = [];
  const a = owner.begin(user);
  const chat = openChat(
    a,
    origin,
    chatId,
    (view) => {
      visible = view.messages.map((m) => m.id);
    },
    (handlers) => {
      ready = handlers.ready;
      receive = handlers.receive;
      disconnect = handlers.reconnecting;
      return {
        start: async () => {},
        stop: async () => {
          stopped++;
        },
      };
    },
    async (req) => {
      calls.push(req);
      return Response.json(
        req.method === "GET"
          ? [first]
          : { ...first, id: "m3", senderId: "worker", content: "Yes" },
      );
    },
  );
  try {
    // History does not wait for the hub (#413 J7).
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(calls[0].url, origin + "/api/messages?chatId=" + chatId);
    assert.deepEqual(visible, ["m1"]);
    receive(first);
    receive({ ...first, id: "m2" });
    receive({ ...first, id: "m4", chatId: id });
    assert.deepEqual(visible, ["m1", "m2"]);
    await ready();
    assert.equal(calls.length, 2, "joining triggers one catch-up read");
    assert.deepEqual(visible, ["m1"], "history is authoritative after a gap");
    assert.equal(await chat.send(" Yes "), "sent");
    assert.deepEqual(await calls[2].json(), { chatId, content: "Yes" });
    assert.deepEqual(visible, ["m1", "m3"]);
    disconnect();
    assert.deepEqual(visible, ["m1", "m3"], "a dropped hub keeps history");
    await ready();
    assert.equal(calls.length, 4);
    assert.deepEqual(visible, ["m1"]);
    owner.clear();
    assert.equal(stopped, 1);
    const before = visible.slice();
    receive({ ...first, id: "m9" });
    await ready();
    assert.deepEqual(visible, before);
    assert.equal(calls.length, 4);
  } finally {
    chat.close();
    owner.clear();
  }
});
test("lost POST response triggers a history reconciliation without resending; revoked access removes history", async () => {
  const { openChat } = await import("../src/browser/chat");
  const owner = new SessionOwner();
  const calls: string[] = [];
  let ready!: () => Promise<void>;
  let phase = "";
  let size = 0;
  const chat = openChat(
    owner.begin(user),
    origin,
    chatId,
    (view) => {
      size = view.messages.length;
      phase = view.phase;
    },
    (events) => {
      ready = events.ready;
      return { start: async () => {}, stop: async () => {} };
    },
    async (r) => {
      calls.push(r.method);
      if (r.method === "POST") throw Error("offline");
      return calls.length === 4
        ? new Response(null, { status: 403 })
        : Response.json(calls.length === 1 ? [] : [first]);
    },
  );
  try {
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(await chat.send("Hello"), "unknown");
    assert.deepEqual(calls, ["GET", "POST", "GET"]);
    assert.equal(size, 1);
    await ready();
    assert.equal(phase, "denied");
    assert.equal(size, 0);
    assert.equal(await chat.send("Hello"), "blocked");
  } finally {
    chat.close();
    owner.clear();
  }
});
test("a new 404 overrides the previously authorized project", async () => {
  const { projectStore } = await import("../src/browser/project-store");
  const owner = new SessionOwner();
  let visible = true;
  const api = projectStore(owner.begin(user), origin, "hirer", async () =>
    visible ? Response.json(job) : new Response(null, { status: 404 }),
  );
  try {
    assert.equal((await api.load(id)).kind, "ready");
    visible = false;
    assert.deepEqual(await api.load(id), { kind: "missing" });
    assert.ok(!JSON.stringify(api.store.getState()).includes(job.title));
  } finally {
    owner.clear();
  }
});

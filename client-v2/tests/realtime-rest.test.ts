// J7: chat history, sends and the inbox work over REST whether or not SignalR does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as tick } from "node:timers/promises";
import { SessionOwner } from "../src/browser/session";
import * as chatModule from "../src/browser/chat";
import * as inboxModule from "../src/browser/inbox";

const origin = "https://w1.example.invalid";
const chatId = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
const profile = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const user = {
  uid: "one",
  email: "one@example.invalid",
  emailVerified: true,
  getIdToken: async () => "token",
};
const message = (id: string, minute: number, extra = {}) => ({
  chatId,
  id,
  senderId: "hirer",
  content: "Message " + id,
  createdAt: `2026-01-01T10:${String(minute).padStart(2, "0")}:00Z`,
  ...extra,
});
const settle = () => tick(5);
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
type Events = Parameters<chatModule.Connect>[0];
function fakeHub(start: () => Promise<void>) {
  const hub: { events?: Events; stops: number } = { stops: 0 };
  const connect: chatModule.Connect = (events) => {
    hub.events = events;
    return {
      start,
      stop: async () => {
        hub.stops++;
      },
    };
  };
  return { hub, connect };
}
type ChatView = {
  phase: string;
  history?: string;
  messages: { id: string; createdAt: string }[];
};

test("chat history and deliberate sends work with the hub down", async () => {
  const owner = new SessionOwner();
  const calls: string[] = [];
  let view: ChatView = { phase: "", messages: [] };
  const { connect } = fakeHub(() => Promise.reject(Error("hub down")));
  const chat = chatModule.openChat(
    owner.begin(user),
    origin,
    chatId,
    (v) => (view = v),
    connect,
    async (req) => {
      calls.push(req.method);
      return req.method === "GET"
        ? Response.json([message("m1", 0)])
        : Response.json({ ...message("m2", 1), senderId: "worker" });
    },
  );
  try {
    await settle();
    assert.equal(view.phase, "offline");
    assert.equal(view.history, "ready");
    assert.deepEqual(
      view.messages.map((m) => m.id),
      ["m1"],
    );
    assert.equal(await chat.send("On my way"), "sent");
    assert.deepEqual(calls, ["GET", "POST"]);
    assert.deepEqual(
      view.messages.map((m) => m.id),
      ["m1", "m2"],
    );
  } finally {
    chat.close();
    owner.clear();
  }
});

test("join-gap events, reconnect catch-up and duplicate deliveries merge by ID in time order", async () => {
  const owner = new SessionOwner();
  const reads = [
    deferred<Response>(),
    deferred<Response>(),
    deferred<Response>(),
  ];
  let n = 0;
  let view: ChatView = { phase: "", messages: [] };
  const { hub, connect } = fakeHub(async () => {});
  const chat = chatModule.openChat(
    owner.begin(user),
    origin,
    chatId,
    (v) => (view = v),
    connect,
    () => reads[n++].promise,
  );
  const ids = () => view.messages.map((m) => m.id);
  try {
    await settle();
    // Pushed while the first history read is still in flight.
    hub.events?.receive(message("m3", 3));
    hub.events?.receive(message("m3", 3));
    hub.events?.receive({ ...message("x", 4), chatId: "other" });
    assert.deepEqual(ids(), ["m3"]);
    reads[0].resolve(Response.json([message("m1", 1)]));
    await settle();
    assert.deepEqual(ids(), ["m1", "m3"]);
    // Joining the group triggers a catch-up read that recovers what the hub missed.
    const joined = hub.events?.ready();
    await settle();
    reads[1].resolve(
      Response.json([message("m1", 1), message("m2", 2), message("m3", 3)]),
    );
    await joined;
    assert.equal(view.phase, "live");
    assert.deepEqual(ids(), ["m1", "m2", "m3"]);
    // A dropped connection keeps the conversation; the rejoin reconciles again.
    hub.events?.reconnecting();
    assert.equal(view.phase, "reconnecting");
    assert.deepEqual(ids(), ["m1", "m2", "m3"]);
    const rejoined = hub.events?.ready();
    await settle();
    reads[2].resolve(
      Response.json([
        message("m1", 1),
        message("m2", 2),
        message("m3", 3),
        message("m4", 4),
      ]),
    );
    await rejoined;
    hub.events?.receive(message("m4", 4));
    assert.deepEqual(ids(), ["m1", "m2", "m3", "m4"]);
    assert.equal(n, 3);
  } finally {
    chat.close();
    owner.clear();
  }
});

test("an uncertain send is reconciled by reading history, never replayed; a definite rejection is not uncertain", async () => {
  const owner = new SessionOwner();
  const calls: string[] = [];
  let post = 0;
  const { connect } = fakeHub(() => Promise.reject(Error("hub down")));
  const chat = chatModule.openChat(
    owner.begin(user),
    origin,
    chatId,
    () => {},
    connect,
    async (req) => {
      calls.push(req.method);
      if (req.method === "POST") {
        post++;
        if (post === 1) throw Error("connection reset");
        if (post === 2) return new Response(null, { status: 503 });
        return new Response(null, { status: 400 });
      }
      return Response.json([message("m1", 1)]);
    },
  );
  try {
    await settle();
    assert.equal(await chat.send("Hello"), "unknown");
    assert.deepEqual(calls, ["GET", "POST", "GET"]);
    await settle();
    assert.deepEqual(calls, ["GET", "POST", "GET"], "No automatic resend");
    assert.equal(await chat.send("Hello"), "unknown");
    assert.equal(await chat.send("Hello"), "failed");
    assert.equal(calls.filter((c) => c === "POST").length, 3);
  } finally {
    chat.close();
    owner.clear();
  }
});

test("denial purges the conversation and blocks sends even with a live hub", async () => {
  const owner = new SessionOwner();
  let view: ChatView = { phase: "", messages: [] };
  let denied = false;
  const { hub, connect } = fakeHub(async () => {});
  const chat = chatModule.openChat(
    owner.begin(user),
    origin,
    chatId,
    (v) => (view = v),
    connect,
    async () =>
      denied
        ? new Response(null, { status: 403 })
        : Response.json([message("m1", 1)]),
  );
  try {
    await settle();
    assert.equal(view.messages.length, 1);
    denied = true;
    await hub.events?.ready();
    assert.equal(view.history, "denied");
    assert.equal(view.messages.length, 0);
    hub.events?.receive(message("m9", 9));
    assert.equal(view.messages.length, 0);
    assert.equal(await chat.send("Hello"), "blocked");
    assert.equal(hub.stops, 1);
  } finally {
    chat.close();
    owner.clear();
  }
});

type NoticeEvents = Parameters<inboxModule.NoticeConnect>[0];
function noticeHub(start: () => Promise<void>, joined = async () => true) {
  const hub: { events?: NoticeEvents; starts: number } = { starts: 0 };
  const connect: inboxModule.NoticeConnect = (events) => {
    hub.events = events;
    return {
      start: () => (hub.starts++, start()),
      stop: async () => {},
      joined,
    };
  };
  return { hub, connect };
}
const notice = (n: number, extra = {}) => ({
  id: `424dc474-4537-4064-95d8-798dc2c8057${n}`,
  recipientId: profile,
  message: "Notice " + n,
  isRead: false,
  createdAt: `2026-01-01T10:0${n}:00Z`,
  actionUrl: "/offers",
  ...extra,
});

test("the inbox reads, marks one and marks all over REST with the hub down", async () => {
  const openInbox = (
    inboxModule as unknown as { openInbox?: typeof inboxModule.openInbox }
  ).openInbox;
  assert.equal(typeof openInbox, "function", "inbox has no REST owner");
  if (!openInbox) return;
  const owner = new SessionOwner();
  const calls: string[] = [];
  const { connect } = noticeHub(() => Promise.reject(Error("hub down")));
  const inbox = openInbox(owner.begin(user), origin, profile, {
    connect,
    send: async (req) => {
      const path = new URL(req.url).pathname;
      calls.push(req.method + " " + path);
      if (req.method === "GET")
        return Response.json([
          notice(1),
          notice(2),
          notice(3, { isRead: true }),
          notice(4, { recipientId: "someone-else" }),
        ]);
      return new Response(null, { status: 204 });
    },
  });
  try {
    await settle();
    const view = inbox.getSnapshot();
    assert.equal(view.history, "ready");
    assert.equal(view.live, "offline");
    assert.deepEqual(
      view.rows.map((r) => r.message),
      ["Notice 3", "Notice 2", "Notice 1"],
      "newest first, other recipients dropped",
    );
    assert.equal(view.unread, 2);
    await inbox.read([notice(2).id]);
    assert.equal(inbox.getSnapshot().unread, 1);
    await inbox.read("all");
    assert.equal(inbox.getSnapshot().unread, 0);
    assert.deepEqual(calls, [
      "GET /api/notifications",
      `PATCH /api/notifications/${notice(2).id}/read`,
      "PATCH /api/notifications",
    ]);
    // Reads confirmed here survive a catch-up that still lists them unread.
    await inbox.retry();
    assert.equal(inbox.getSnapshot().unread, 0);
  } finally {
    inbox.close();
    owner.clear();
  }
});

test("inbox join gap, reconnect catch-up, deduplication and denial purge", async () => {
  const openInbox = (
    inboxModule as unknown as { openInbox?: typeof inboxModule.openInbox }
  ).openInbox;
  assert.equal(typeof openInbox, "function", "inbox has no REST owner");
  if (!openInbox) return;
  const owner = new SessionOwner();
  const reads = [
    deferred<Response>(),
    deferred<Response>(),
    deferred<Response>(),
    deferred<Response>(),
  ];
  let n = 0;
  const { hub, connect } = noticeHub(async () => {});
  const inbox = openInbox(owner.begin(user), origin, profile, {
    connect,
    send: () => reads[n++].promise,
  });
  const messages = () => inbox.getSnapshot().rows.map((r) => r.message);
  let last: Promise<void> | undefined;
  try {
    await settle();
    assert.equal(n, 2, "REST read and post-join catch-up both started");
    hub.events?.receive(notice(5));
    hub.events?.receive(notice(5));
    assert.deepEqual(messages(), ["Notice 5"]);
    reads[0].resolve(Response.json([notice(1)]));
    reads[1].resolve(Response.json([notice(1), notice(2)]));
    await settle();
    assert.deepEqual(messages(), ["Notice 5", "Notice 2", "Notice 1"]);
    assert.equal(inbox.getSnapshot().live, "live");
    // A dropped hub keeps the rows; reconnecting re-reads and merges by ID.
    hub.events?.closed();
    assert.equal(inbox.getSnapshot().live, "offline");
    assert.equal(messages().length, 3);
    hub.events?.reconnected();
    await settle();
    reads[2].resolve(
      Response.json([notice(1), notice(2), notice(5), notice(6)]),
    );
    await settle();
    assert.deepEqual(messages(), [
      "Notice 6",
      "Notice 5",
      "Notice 2",
      "Notice 1",
    ]);
    last = inbox.retry();
  } finally {
    reads[3].resolve(new Response(null, { status: 401 }));
    await last;
    await settle();
    assert.equal(inbox.getSnapshot().history, "denied");
    assert.deepEqual(messages(), [], "denial purges rows");
    inbox.close();
    owner.clear();
  }
});

test("one inbox per session generation, shared until that session ends", async () => {
  const inboxFor = (
    inboxModule as unknown as {
      inboxFor?: (
        s: ReturnType<SessionOwner["begin"]>,
        o: string,
        p: string,
        d: unknown,
      ) => { getSnapshot: () => { history: string } };
    }
  ).inboxFor;
  assert.equal(typeof inboxFor, "function", "no session-owned inbox");
  if (!inboxFor) return;
  const owner = new SessionOwner();
  const deps = {
    connect: noticeHub(() => Promise.reject(Error("down"))).connect,
    send: async () => Response.json([notice(1)]),
  };
  const first = owner.begin(user);
  const a = inboxFor(first, origin, profile, deps);
  assert.equal(
    inboxFor(first, origin, profile, deps),
    a,
    "badge and page share",
  );
  // Same UID, fresh login: a new generation never reuses the previous rows.
  const second = owner.begin(user);
  const b = inboxFor(second, origin, profile, deps);
  assert.notEqual(b, a);
  assert.ok(first.signal.aborted);
  owner.clear();
});

// K4/J7: an authorization denial on any inbox call (read, mark one, mark all) clears the rows
// and the unread badge, stops live delivery and keeps late events out until a fresh REST read
// proves authorization again (judge extra.log:1-2: "inbox PATCH one denied ready 1 1").
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as tick } from "node:timers/promises";
import { SessionOwner } from "../src/browser/session";
import * as inboxModule from "../src/browser/inbox";
import { ApiFailure } from "../src/browser/api";

const origin = "https://w1.example.invalid";
const profile = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const user = {
  uid: "one",
  email: "one@example.invalid",
  emailVerified: true,
  getIdToken: async () => "token",
};
const settle = () => tick(5);
const notice = (n: number, extra = {}) => ({
  id: `424dc474-4537-4064-95d8-798dc2c8057${n}`,
  recipientId: profile,
  message: "Notice " + n,
  isRead: false,
  createdAt: `2026-01-01T10:0${n}:00Z`,
  actionUrl: "/offers",
  ...extra,
});
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
type Events = Parameters<inboxModule.NoticeConnect>[0];
/** A hub that joins at once and records starts and stops. */
function liveHub() {
  const hub: { events?: Events; starts: number; stops: number } = {
    starts: 0,
    stops: 0,
  };
  const connect: inboxModule.NoticeConnect = (events) => {
    hub.events = events;
    return {
      start: async () => {
        hub.starts++;
      },
      stop: async () => {
        hub.stops++;
      },
      joined: async () => true,
    };
  };
  return { hub, connect };
}

for (const [label, ids] of [
  ["mark one", "one"],
  ["mark all", "all"],
] as const)
  for (const status of [401, 403])
    test(`K4: ${status} on ${label} purges rows and badge, stops live delivery and ignores late events`, async () => {
      const owner = new SessionOwner();
      const { hub, connect } = liveHub();
      let gets = 0;
      // The first read (started before the denial) is still in flight when the denial lands;
      // the post-join catch-up read fills the inbox.
      const late = deferred<Response>();
      const inbox = inboxModule.openInbox(owner.begin(user), origin, profile, {
        connect,
        send: async (req) => {
          if (req.method === "GET") {
            gets++;
            if (gets === 1) return late.promise;
            return Response.json([notice(1), notice(2)]);
          }
          return new Response(null, { status });
        },
      });
      try {
        await settle();
        assert.equal(inbox.getSnapshot().history, "ready");
        assert.equal(inbox.getSnapshot().live, "live");
        assert.equal(inbox.getSnapshot().unread, 2);
        const stopsBefore = hub.stops;
        await assert.rejects(
          inbox.read(ids === "all" ? "all" : [notice(1).id]),
          (e: unknown) => e instanceof ApiFailure,
        );
        let view = inbox.getSnapshot();
        assert.equal(view.history, "denied");
        assert.deepEqual(view.rows, [], "rows purged");
        assert.equal(view.unread, 0, "badge cleared");
        assert.equal(view.live, "offline");
        assert.ok(hub.stops > stopsBefore, "live delivery stopped");
        // Late pushes, a reconnect and a read started before the denial change nothing.
        hub.events?.receive(notice(3));
        hub.events?.reconnected();
        late.resolve(Response.json([notice(1), notice(2), notice(4)]));
        await settle();
        await inbox.reconnect();
        await assert.rejects(inbox.read("all"));
        view = inbox.getSnapshot();
        assert.equal(view.history, "denied");
        assert.deepEqual(view.rows, []);
        assert.equal(view.unread, 0);
        assert.equal(view.live, "offline");
      } finally {
        inbox.close();
        owner.clear();
      }
    });

test("K4: a fresh successful read proves authorization again and resumes live delivery", async () => {
  const owner = new SessionOwner();
  const { hub, connect } = liveHub();
  let allowed = true;
  const inbox = inboxModule.openInbox(owner.begin(user), origin, profile, {
    connect,
    send: async (req) => {
      if (!allowed) return new Response(null, { status: 403 });
      if (req.method === "GET") return Response.json([notice(1)]);
      return new Response(null, { status: 204 });
    },
  });
  try {
    await settle();
    allowed = false;
    await assert.rejects(inbox.read([notice(1).id]));
    assert.equal(inbox.getSnapshot().history, "denied");
    // Still refused: stays denied and empty.
    await inbox.retry();
    assert.equal(inbox.getSnapshot().history, "denied");
    assert.deepEqual(inbox.getSnapshot().rows, []);
    const starts = hub.starts;
    allowed = true;
    await inbox.retry();
    await settle();
    const view = inbox.getSnapshot();
    assert.equal(view.history, "ready");
    assert.deepEqual(
      view.rows.map((r) => r.message),
      ["Notice 1"],
    );
    assert.equal(view.unread, 1);
    assert.ok(hub.starts > starts, "the hub is rejoined");
    assert.equal(view.live, "live");
    hub.events?.receive(notice(2));
    assert.equal(inbox.getSnapshot().unread, 2, "pushes are accepted again");
  } finally {
    inbox.close();
    owner.clear();
  }
});

test("K4: a denial while the hub is still connecting keeps that connection from delivering", async () => {
  const owner = new SessionOwner();
  const started = deferred<void>();
  let stops = 0;
  let events: Events | undefined;
  const inbox = inboxModule.openInbox(owner.begin(user), origin, profile, {
    connect: (e) => {
      events = e;
      return {
        start: () => started.promise,
        stop: async () => {
          stops++;
        },
        joined: async () => true,
      };
    },
    send: async () => new Response(null, { status: 401 }),
  });
  try {
    await settle();
    assert.equal(inbox.getSnapshot().history, "denied");
    const before = stops;
    started.resolve();
    await settle();
    assert.ok(stops > before, "the late connection is stopped");
    assert.equal(inbox.getSnapshot().live, "offline");
    events?.receive(notice(1));
    assert.deepEqual(inbox.getSnapshot().rows, []);
  } finally {
    inbox.close();
    owner.clear();
  }
});

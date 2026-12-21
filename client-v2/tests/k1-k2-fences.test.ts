// #413 K1, K2: late bodies and overlapping holds never cross an account boundary; bootstrap
// writes are never duplicated or recorded after the session that made them has gone.
import { test } from "node:test";
import assert from "node:assert/strict";

const origin = "https://api.example.invalid";
const id = "11111111-2222-4333-8444-555555555555";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
function identity(uid = "a", last = "Mon, 01 Jan 2029 10:00:00 GMT") {
  return {
    uid,
    email: uid + "@example.invalid",
    emailVerified: true,
    displayName: null,
    getIdToken: async () => uid + "-token",
    metadata: { lastSignInTime: last },
  };
}
/** A response whose headers arrive now and whose body arrives when the test says so. */
function lateBody() {
  const body = deferred<unknown>();
  const response = new Response(
    new ReadableStream({
      async start(controller) {
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify(await body.promise)),
        );
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
  return { response, release: body.resolve };
}

test("a body that arrives after A→B or a fresh same-UID login is never returned (K1)", async () => {
  const { SessionOwner, ExpiredSession } =
    await import("../src/browser/session");
  const { apiRequest } = await import("../src/browser/api");
  const posts = await import("../src/browser/posts");
  const { createEntityStore } = await import("../src/browser/entity-store");
  for (const next of ["b", "a"]) {
    const owner = new SessionOwner();
    // Raw body reads: json and text.
    for (const read of ["json", "text"] as const) {
      const a = owner.begin(identity("a"));
      const late = lateBody();
      const response = await apiRequest(a, origin, "GET", "/api/posts", {
        send: async () => late.response,
      });
      const body = response[read]();
      owner.begin(identity(next));
      owner.begin(identity("a")); // and back again: still a different session
      late.release({ title: "A's private body" });
      await assert.rejects(body, ExpiredSession, `${read} after → ${next}`);
    }
    // The editor's own call: A's edit reply settles under the next viewer.
    const c = owner.begin(identity("a"));
    const late = lateBody();
    const saved = posts.editPost(
      c,
      origin,
      id,
      { title: "Oak repair", content: "Replace cracked board" },
      async () => late.response,
    );
    await tick();
    owner.begin(identity(next));
    const store = createEntityStore();
    late.release({
      id,
      title: "old post",
      content: "old content",
      upvotes: 1,
      downvotes: 0,
      isUpvoted: true,
    });
    await assert.rejects(saved, ExpiredSession);
    assert.equal(store.get("post", id), undefined);
  }
});

test("the same session still reads its own body, and guests are unaffected (K1)", async () => {
  const { SessionOwner } = await import("../src/browser/session");
  const { apiRequest } = await import("../src/browser/api");
  const s = new SessionOwner().begin(identity("a"));
  const late = lateBody();
  const response = await apiRequest(s, origin, "GET", "/api/posts", {
    send: async () => late.response,
  });
  const copy = response.clone();
  late.release({ ok: 1 });
  assert.deepEqual(await response.json(), { ok: 1 });
  assert.deepEqual(await copy.json(), { ok: 1 });
  const guest = await apiRequest(null, origin, "GET", "/api/posts", {
    send: async () => Response.json([1]),
  });
  assert.deepEqual(await guest.json(), [1]);
});

test("owned() settles a step only for the session that started it (K1)", async () => {
  const { SessionOwner, ExpiredSession, owned, isCurrent } =
    await import("../src/browser/session");
  const owner = new SessionOwner();
  const a = owner.begin(identity("a"));
  const lazy = deferred<{ name: string }>();
  const step = owned(a, lazy.promise);
  owner.begin(identity("a")); // a fresh login at the same UID
  lazy.resolve({ name: "late import" });
  await assert.rejects(step, ExpiredSession);
  assert.equal(isCurrent(a), false);
  const b = owner.begin(identity("b"));
  assert.equal(await owned(b, Promise.resolve(1)), 1);
  await assert.rejects(owned(b, Promise.reject(Error("x"))), /x/);
});

function lifecycle() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  return { win, doc };
}

test("a pending sign-out keeps its own hold through a tab switch: nothing is dispatched (K2)", async () => {
  const { coordinator, watchLifecycle } =
    await import("../src/browser/coordinator");
  const { apiRequest } = await import("../src/browser/api");
  const user = identity("a");
  let state: { kind: string; session?: never } = { kind: "checking" };
  const auth = {
    authStateReady: async () => undefined,
    currentUser: user as typeof user | null,
  };
  const runtime = coordinator(
    origin,
    (v) => {
      state = v as typeof state;
    },
    async () =>
      Response.json({
        id: "p",
        email: user.email,
        isBanned: false,
        isOnboarded: true,
      }),
  );
  await runtime.observe(user);
  await tick();
  assert.equal(state.kind, "ready");
  const { win, doc } = lifecycle();
  const life = watchLifecycle(runtime, auth, {
    window: win,
    document: doc,
    settle: async () => undefined,
  });
  const signOut = deferred<void>();
  const guarded = life.guard(() => signOut.promise);
  let dispatched = 0;
  const work = apiRequest(
    (state as unknown as { session: never }).session,
    origin,
    "POST",
    "/api/posts",
    {
      send: async () => {
        dispatched++;
        return Response.json({});
      },
    },
  );
  await tick();
  assert.equal(dispatched, 0, "held while signing out");
  // Tab switch and return, and a cross-tab storage event, while sign-out is still pending.
  doc.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(Object.assign(new Event("storage"), { key: null }));
  await tick();
  await tick();
  assert.equal(
    dispatched,
    0,
    "another hold's release does not release this one",
  );
  auth.currentUser = null;
  signOut.resolve();
  await guarded;
  await assert.rejects(work);
  assert.equal(dispatched, 0, "the old session never sends after logout");
  assert.equal(state.kind, "guest");
  life.dispose();
  runtime.dispose();
});

test("a failed sign-out releases its hold and the same session continues (K2)", async () => {
  const { coordinator, watchLifecycle } =
    await import("../src/browser/coordinator");
  const user = identity("a");
  const states: { kind: string; session?: { token(): Promise<string> } }[] = [];
  const auth = { authStateReady: async () => undefined, currentUser: user };
  const runtime = coordinator(
    origin,
    (v) => states.push(v as (typeof states)[number]),
    async () =>
      Response.json({
        id: "p",
        email: user.email,
        isBanned: false,
        isOnboarded: true,
      }),
  );
  await runtime.observe(user);
  const { win, doc } = lifecycle();
  const life = watchLifecycle(runtime, auth, { window: win, document: doc });
  const token = states.at(-1)!.session!.token();
  await assert.rejects(
    life.guard(async () => {
      throw Error("network");
    }),
  );
  assert.equal(await token, "a-token");
  life.dispose();
  runtime.dispose();
});

test("a late identity-sync success after logout is not recorded as done (K2)", async () => {
  const { SessionOwner } = await import("../src/browser/session");
  const { reconcile } = await import("../src/browser/bootstrap");
  for (const next of [null, "a", "b"]) {
    const owner = new SessionOwner();
    const ledger = new Map();
    const reply = deferred<Response>();
    let puts = 0;
    const sync = reconcile(
      owner.begin(identity("a")),
      origin,
      () => {
        puts++;
        return reply.promise;
      },
      ledger,
    );
    await tick();
    if (next) owner.begin(identity(next));
    else owner.clear();
    reply.resolve(new Response(null, { status: 204 }));
    await sync;
    assert.equal(puts, 1);
    assert.equal(ledger.get("a"), undefined, `after → ${next ?? "logout"}`);
  }
});

test("419 then provisioning never repeats the identity PUT in the same session (K2)", async () => {
  const { coordinator } = await import("../src/browser/coordinator");
  for (const [provision, later] of [
    [204, 0],
    [503, 1],
    [409, 0],
  ] as const) {
    const methods: string[] = [];
    let reads = 0;
    const user = identity("a");
    const send = async (req: Request) => {
      methods.push(req.method);
      if (req.method === "PUT")
        return new Response(null, {
          status: methods.length === 2 ? provision : 204,
        });
      reads++;
      if (reads === 1) return new Response(null, { status: 419 });
      return Response.json({
        id: "p",
        email: user.email,
        isBanned: false,
        isOnboarded: true,
      });
    };
    const states: { kind: string }[] = [];
    const runtime = coordinator(origin, (v) => states.push(v), send);
    await runtime.observe(user);
    await tick();
    await tick();
    assert.equal(states.at(-1)!.kind, "ready", String(provision));
    assert.deepEqual(methods, ["GET", "PUT", "GET"], String(provision));
    // A fresh sign-in at the same UID in this tree: only an uncertain write is tried again.
    await runtime.observe(identity("a", "Tue, 02 Jan 2029 10:00:00 GMT"));
    await tick();
    await tick();
    assert.equal(
      methods.filter((m) => m === "PUT").length,
      1 + later,
      `later session after ${provision}`,
    );
    runtime.dispose();
  }
});

test("the provisioning write carries the approved provider photo like the sync (K2, J17)", async () => {
  const { SessionOwner } = await import("../src/browser/session");
  const { bootstrap } = await import("../src/browser/bootstrap");
  const bodies: unknown[] = [];
  let reads = 0;
  const user = {
    ...identity("a"),
    photoURL: "https://lh3.googleusercontent.com/a/photo",
  };
  const result = await bootstrap(new SessionOwner().begin(user), origin, {
    send: async (req) => {
      if (req.method === "PUT") {
        bodies.push(await req.json());
        return new Response(null, { status: 204 });
      }
      return ++reads === 1
        ? new Response(null, { status: 419 })
        : Response.json({
            id: "p",
            email: user.email,
            isBanned: false,
            isOnboarded: true,
          });
    },
  });
  assert.deepEqual(result, { kind: "ready", profileId: "p", bound: "done" });
  assert.deepEqual(bodies, [
    {
      email: user.email,
      providerId: "a",
      profilePictureUrl: "https://lh3.googleusercontent.com/a/photo",
    },
  ]);
});

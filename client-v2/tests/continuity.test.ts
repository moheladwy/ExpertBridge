// J16 work continuity across hide/show; J22 account bootstrap outcomes and late-write fences.
import { test } from "node:test";
import assert from "node:assert/strict";

const origin = "https://api.example.invalid";
type Kind = { kind: string; session?: { key: string; signal: AbortSignal } };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function identity(uid = "one", last = "Mon, 01 Jan 2029 10:00:00 GMT") {
  return {
    uid,
    email: uid + "@example.invalid",
    emailVerified: true,
    displayName: null,
    getIdToken: async () => uid + "-token",
    metadata: { lastSignInTime: last },
  };
}
function api() {
  const calls: string[] = [];
  const send = async (req: Request) => {
    calls.push(req.method + " " + new URL(req.url).pathname);
    if (new URL(req.url).pathname === "/api/users")
      return Response.json({ id: "u" });
    return Response.json({
      id: "profile",
      email: "one@example.invalid",
      isOnboarded: true,
      isBanned: false,
    });
  };
  return { calls, send };
}
function page() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const fire = (target: EventTarget, type: string, extra = {}) =>
    target.dispatchEvent(Object.assign(new Event(type), extra));
  return { win, doc, fire };
}

test("ordinary hide/show keeps a proven continuous owner: same session, no profile read (J16)", async () => {
  const { coordinator, watchLifecycle } =
    await import("../src/browser/coordinator");
  const states: Kind[] = [];
  const { calls, send } = api();
  const runtime = coordinator(origin, (s) => states.push(s as Kind), send);
  const user = identity();
  const auth = { authStateReady: async () => undefined, currentUser: user };
  const { win, doc, fire } = page();
  const life = watchLifecycle(runtime, auth, {
    window: win,
    document: doc,
    settle: async () => undefined,
  });
  await runtime.observe(user);
  const reads = calls.filter((c) => c === "GET /api/profiles").length;
  const ready = states.at(-1)!;
  assert.equal(ready.kind, "ready");
  // Tab switch or screen lock, then back.
  doc.hidden = true;
  fire(doc, "visibilitychange");
  doc.hidden = false;
  fire(doc, "visibilitychange");
  await tick();
  await tick();
  assert.equal(states.at(-1), ready, "no state change was published");
  assert.ok(!ready.session!.signal.aborted, "private work was not aborted");
  assert.equal(
    calls.filter((c) => c === "GET /api/profiles").length,
    reads,
    "no extra profile read",
  );
  // Routine token rotation is not a new session either.
  await runtime.observe(user);
  assert.equal(states.at(-1), ready);
  life.dispose();
  runtime.dispose();
});

test("a failed sign-out keeps the same session mounted; a successful one becomes guest (J16, J20)", async () => {
  const { coordinator, watchLifecycle } =
    await import("../src/browser/coordinator");
  const states: Kind[] = [];
  const { send } = api();
  const runtime = coordinator(origin, (s) => states.push(s as Kind), send);
  const user = identity();
  const auth: {
    authStateReady: () => Promise<void>;
    currentUser: ReturnType<typeof identity> | null;
  } = { authStateReady: async () => undefined, currentUser: user };
  const { win, doc } = page();
  const life = watchLifecycle(runtime, auth, { window: win, document: doc });
  await runtime.observe(user);
  const ready = states.at(-1)!;
  assert.equal(ready.kind, "ready");
  await assert.rejects(
    life.guard(async () => {
      throw new Error("Blocked by test");
    }),
  );
  assert.equal(
    states.at(-1),
    ready,
    "no checking/remount after a failed sign-out",
  );
  assert.ok(!ready.session!.signal.aborted, "the session was not replaced");
  await life.guard(async () => {
    auth.currentUser = null;
  });
  assert.equal(states.at(-1)!.kind, "guest");
  assert.ok(ready.session!.signal.aborted, "the signed-out session is fenced");
  life.dispose();
  runtime.dispose();
});

test("BFCache restore suspends private work and starts a new generation (J16)", async () => {
  const { coordinator, watchLifecycle } =
    await import("../src/browser/coordinator");
  const states: Kind[] = [];
  const runtime = coordinator(
    origin,
    (s) => states.push(s as Kind),
    api().send,
  );
  const user = identity();
  const { win, doc, fire } = page();
  watchLifecycle(
    runtime,
    { authStateReady: async () => undefined, currentUser: user },
    { window: win, document: doc },
  );
  await runtime.observe(user);
  const first = states.at(-1)!;
  fire(win, "pagehide", { persisted: true });
  assert.equal(states.at(-1)!.kind, "checking");
  assert.ok(first.session!.signal.aborted);
  fire(win, "pageshow", { persisted: true });
  for (let i = 0; i < 5 && states.at(-1)!.kind !== "ready"; i++) await tick();
  assert.equal(states.at(-1)!.kind, "ready");
  assert.notEqual(states.at(-1)!.session!.key, first.session!.key);
});

test("a fresh same-UID sign-in in another tab is a new generation, never matched by UID alone (J16)", async () => {
  const { coordinator, watchLifecycle } =
    await import("../src/browser/coordinator");
  const states: Kind[] = [];
  const runtime = coordinator(
    origin,
    (s) => states.push(s as Kind),
    api().send,
  );
  const user = identity();
  const auth = {
    authStateReady: async () => undefined,
    currentUser: user as ReturnType<typeof identity> | null,
  };
  const { win, doc, fire } = page();
  watchLifecycle(runtime, auth, {
    window: win,
    document: doc,
    settle: async () => undefined,
  });
  await runtime.observe(user);
  const first = states.at(-1)!;
  // Firebase copies the other tab's sign-in into the same User object (same UID).
  user.metadata.lastSignInTime = "Tue, 02 Jan 2029 10:00:00 GMT";
  fire(win, "storage", { key: "firebase:authUser:demo:expertbridge-v2" });
  for (let i = 0; i < 5 && states.at(-1) === first; i++) await tick();
  await tick();
  assert.ok(first.session!.signal.aborted);
  assert.equal(states.at(-1)!.kind, "ready");
  assert.notEqual(states.at(-1)!.session!.key, first.session!.key);
});

test("an ambiguous cross-tab change holds private requests; a replaced account fails them (J16, J4)", async () => {
  const { coordinator, watchLifecycle } =
    await import("../src/browser/coordinator");
  const { ExpiredSession } = await import("../src/browser/session");
  const states: Kind[] = [];
  const runtime = coordinator(
    origin,
    (s) => states.push(s as Kind),
    api().send,
  );
  const alice = identity("one");
  const auth = {
    authStateReady: async () => undefined,
    currentUser: alice as ReturnType<typeof identity> | null,
  };
  const settle = deferred<void>();
  const { win, doc, fire } = page();
  watchLifecycle(runtime, auth, {
    window: win,
    document: doc,
    settle: () => settle.promise,
  });
  await runtime.observe(alice);
  const ready = states.at(-1) as Kind & {
    session: { token: () => Promise<string> };
  };
  fire(win, "storage", { key: "firebase:authUser:x" });
  let settled = false;
  const held = ready.session.token().finally(() => {
    settled = true;
  });
  await tick();
  assert.equal(settled, false, "token waits while identity is unproven");
  // Same owner: the hold is released and the same session continues.
  settle.resolve();
  assert.equal(await held, "one-token");
  assert.equal(states.at(-1), ready);
  // Now a different account arrived in the other tab.
  const again = deferred<void>();
  watchLifecycle(runtime, auth, {
    window: win,
    document: doc,
    settle: () => again.promise,
  });
  fire(win, "storage", { key: null });
  const late = ready.session.token();
  auth.currentUser = identity("two");
  again.resolve();
  await assert.rejects(late, ExpiredSession);
});

test("identity sync records success only on 2xx and retries uncertain results later (J22)", async () => {
  const { reconcile } = await import("../src/browser/bootstrap");
  const { SessionOwner } = await import("../src/browser/session");
  const owner = new SessionOwner();
  const ledger = new Map();
  const replies = [503, 503, 200];
  let puts = 0;
  const send = async () => {
    puts++;
    return new Response(null, { status: replies.shift() });
  };
  for (let i = 0; i < 4; i++)
    await reconcile(owner.begin(identity()), origin, send, ledger);
  assert.equal(puts, 3, "two 503s are not success; the 2xx is recorded once");
  const refused = new Map();
  let conflicts = 0;
  const conflict = async () => {
    conflicts++;
    return new Response(null, { status: 409 });
  };
  await reconcile(owner.begin(identity()), origin, conflict, refused);
  await reconcile(owner.begin(identity()), origin, conflict, refused);
  assert.equal(conflicts, 1, "a 409 is final for this tree, never success");
  assert.equal(refused.get("one"), "refused");
  const throttled = new Map();
  let limited = 0;
  const limit = async () => {
    limited++;
    return new Response(null, { status: limited === 1 ? 429 : 204 });
  };
  await reconcile(owner.begin(identity()), origin, limit, throttled);
  assert.equal(throttled.size, 0, "throttling is uncertain, not recorded");
  await reconcile(owner.begin(identity()), origin, limit, throttled);
  assert.equal(throttled.get("one"), "done");
});

test("a token resolved after logout or an account switch sends no identity write (J22)", async () => {
  const { reconcile, register, Cancelled } =
    await import("../src/browser/bootstrap");
  const { SessionOwner } = await import("../src/browser/session");
  const owner = new SessionOwner();
  const token = deferred<string>();
  let sent = 0;
  const send = async () => {
    sent++;
    return Response.json({});
  };
  const session = owner.begin({
    ...identity(),
    getIdToken: () => token.promise,
  });
  const ledger = new Map();
  const sync = reconcile(session, origin, send, ledger);
  owner.clear(); // logout
  token.resolve("old-token");
  await sync;
  assert.equal(sent, 0);
  assert.equal(ledger.size, 0, "nothing recorded for the stale write");
  // Registration after sign-up: the identity changed while its token was pending.
  const pending = deferred<string>();
  let live = true;
  const bound = register(
    { ...identity("new"), getIdToken: () => pending.promise },
    origin,
    { firstName: "Amr", lastName: "Salem" },
    { send, live: () => live },
  );
  live = false;
  pending.resolve("late");
  await assert.rejects(bound, Cancelled);
  assert.equal(sent, 0);
});

test("sign-up reports the real binding and mail outcome and stops after logout (J22)", async () => {
  const { enroll, Cancelled } = await import("../src/browser/bootstrap");
  const notes: unknown[] = [];
  const steps = (status: number, mail: () => Promise<unknown>) => ({
    name: async () => undefined,
    mail,
    live: () => true,
    note: (update: unknown) => notes.push(update),
    send: async () => new Response(null, { status }),
  });
  const names = { firstName: "Amr", lastName: "Salem" };
  assert.deepEqual(
    await enroll(
      identity("a"),
      origin,
      names,
      steps(200, async () => {
        throw Object.assign(new Error(), { code: "auth/too-many-requests" });
      }),
    ),
    { binding: "ok", mail: "failed" },
  );
  assert.deepEqual(notes, [
    { binding: "pending", mail: "pending" },
    { binding: "ok" },
    { mail: "failed" },
  ]);
  assert.deepEqual(
    await enroll(
      identity("b"),
      origin,
      names,
      steps(409, async () => {}),
    ),
    { binding: "conflict", mail: "sent" },
  );
  assert.deepEqual(
    await enroll(
      identity("c"),
      origin,
      names,
      steps(503, async () => {}),
    ),
    { binding: "unavailable", mail: "sent" },
  );
  // Logout after the binding: no verification mail, no stale outcome.
  let live = true,
    mails = 0;
  notes.length = 0;
  await assert.rejects(
    enroll(identity("d"), origin, names, {
      ...steps(200, async () => {
        mails++;
      }),
      live: () => live,
      name: async () => {
        live = false;
      },
    }),
    Cancelled,
  );
  assert.equal(mails, 0);
  assert.deepEqual(notes, [{ binding: "pending", mail: "pending" }]);
});

test("C26 receives the real outcome across navigation, including a later resend (J22)", async () => {
  const { coordinator } = await import("../src/browser/coordinator");
  const states: { kind: string; enrollment?: unknown }[] = [];
  const runtime = coordinator(origin, (s) => states.push(s), api().send);
  const user = { ...identity("new"), emailVerified: false };
  runtime.enroll("new", { binding: "pending", mail: "pending" });
  await runtime.observe(user);
  assert.deepEqual(states.at(-1), {
    kind: "verify",
    email: "new@example.invalid",
    enrollment: { binding: "pending", mail: "pending" },
  });
  runtime.enroll("new", { binding: "ok" });
  runtime.enroll("new", { mail: "failed" });
  assert.deepEqual(states.at(-1)!.enrollment, {
    binding: "ok",
    mail: "failed",
  });
  runtime.enroll("new", { mail: "sent" });
  assert.deepEqual(states.at(-1)!.enrollment, { binding: "ok", mail: "sent" });
  // Another account never inherits the record.
  await runtime.observe({ ...identity("other"), emailVerified: false });
  assert.deepEqual(states.at(-1), {
    kind: "verify",
    email: "other@example.invalid",
  });
});

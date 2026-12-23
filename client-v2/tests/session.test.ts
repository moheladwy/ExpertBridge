import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

const identity = (
  uid: string,
  getIdToken: (refresh?: boolean) => Promise<string> = async () =>
    uid + "-test",
) => ({
  uid,
  email: uid + "@example.invalid",
  emailVerified: true,
  getIdToken,
});
function deferred<T>() {
  let resolve!: (x: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("refresh belongs only to one session, even on a fresh same-UID login", async () => {
  assert.ok(
    existsSync("src/browser/session.ts"),
    "session boundary not implemented",
  );
  const { SessionOwner, ExpiredSession } =
    await import("../src/browser/session");
  const owner = new SessionOwner();
  const delayed = deferred<string>();
  let calls = 0;
  const a = owner.begin(
    identity("one", async () => {
      calls++;
      return delayed.promise;
    }),
  );
  const first = a.token(true),
    second = a.token(true);
  assert.equal(calls, 1);
  const b = owner.begin(identity("two"));
  assert.ok(a.signal.aborted);
  assert.equal(await b.token(true), "two-test");
  delayed.resolve("obsolete");
  await Promise.all([
    assert.rejects(first, ExpiredSession),
    assert.rejects(second, ExpiredSession),
  ]);
  const replacement = owner.begin(identity("two"));
  assert.notEqual(replacement.key, b.key);
  await assert.rejects(b.token(), ExpiredSession);
  owner.clear();
  assert.ok(replacement.signal.aborted);
});

const origin = "https://staging.example.invalid";
const profile = {
  id: "p-1",
  userId: "server-id",
  email: "one@example.invalid",
  isOnboarded: true,
  isBanned: false,
  phoneNumber: "omit",
};
test("verified accounts take the GET-only path; unverified users can provision explicitly but cannot read a profile", async () => {
  assert.ok(
    existsSync("src/browser/bootstrap.ts"),
    "missing profile bootstrap",
  );
  const { SessionOwner } = await import("../src/browser/session");
  const { bootstrap } = await import("../src/browser/bootstrap");
  const owner = new SessionOwner();
  const requests: Request[] = [];
  const send = async (req: Request) => {
    requests.push(req);
    return Response.json(profile);
  };
  const a = owner.begin(identity("one"));
  assert.deepEqual(await bootstrap(a, origin, { send }), {
    kind: "ready",
    profileId: "p-1",
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, origin + "/api/profiles");
  const b = owner.begin({ ...identity("two"), emailVerified: false });
  assert.deepEqual(await bootstrap(b, origin, { send }), { kind: "verify" });
  assert.equal(requests.length, 1);
  assert.deepEqual(await bootstrap(b, origin, { send, provisionNew: true }), {
    kind: "verify",
  });
  assert.equal(requests.length, 2);
  const req = requests[1];
  assert.equal(req.url, origin + "/api/users");
  assert.equal(req.method, "PUT");
  assert.deepEqual(await req.json(), { email: b.email, providerId: b.uid });
  assert.equal(req.headers.get("authorization"), "Bearer two-test");
  assert.equal(req.credentials, "omit");
  assert.equal(req.redirect, "error");
});

test("419 permits one binding attempt and a single authoritative reread, not a mutation retry", async () => {
  const { SessionOwner } = await import("../src/browser/session");
  const { bootstrap } = await import("../src/browser/bootstrap");
  for (const [statuses, kind] of [
    [[419, 200, 200], "ready"],
    [[419, 409, 419], "conflict"],
    [[419, 409, 200], "ready"],
    [[419, 500, 419], "conflict"],
    [[401], "reauth"],
    [[403], "denied"],
    [[503], "unavailable"],
  ] as const) {
    const owner = new SessionOwner();
    const attempts: string[] = [];
    const result = await bootstrap(owner.begin(identity("one")), origin, {
      send: async (r) => {
        attempts.push(r.method);
        return Response.json(profile, {
          status: statuses[attempts.length - 1] ?? 500,
        });
      },
    });
    assert.equal(result.kind, kind);
    assert.deepEqual(
      attempts,
      statuses.length === 3 ? ["GET", "PUT", "GET"] : ["GET"],
    );
  }
});
test("the API's coded 409 for an unprovisioned session (#476) recovers like 419", async () => {
  const { SessionOwner } = await import("../src/browser/session");
  const { bootstrap } = await import("../src/browser/bootstrap");
  const unprovisioned = () =>
    Response.json(
      { status: 409, code: "profile_not_provisioned" },
      { status: 409, headers: { "Retry-After": "2" } },
    );
  for (const [replies, kind, sent] of [
    [
      [
        unprovisioned,
        () => Response.json(profile),
        () => Response.json(profile),
      ],
      "ready",
      ["GET", "PUT", "GET"],
    ],
    [
      [unprovisioned, () => Response.json({}, { status: 409 }), unprovisioned],
      "conflict",
      ["GET", "PUT", "GET"],
    ],
    [
      [() => Response.json({ title: "Conflict" }, { status: 409 })],
      "conflict",
      ["GET"],
    ],
  ] as const) {
    const attempts: string[] = [];
    const result = await bootstrap(
      new SessionOwner().begin(identity("one")),
      origin,
      {
        send: async (r) => {
          attempts.push(r.method);
          return (
            replies[attempts.length - 1] ??
            (() => new Response(null, { status: 500 }))
          )();
        },
      },
    );
    assert.equal(result.kind, kind);
    assert.deepEqual(attempts, sent);
  }
});
test("switch while provisioning cancels A without a follow-up read or a stale result for B", async () => {
  const { SessionOwner, ExpiredSession } =
    await import("../src/browser/session");
  const { bootstrap } = await import("../src/browser/bootstrap");
  const owner = new SessionOwner();
  const started = deferred<Request>();
  const delayed = deferred<Response>();
  let count = 0;
  const a = bootstrap(owner.begin(identity("one")), origin, {
    send: async (r) => {
      count++;
      if (r.method === "GET") return new Response(null, { status: 419 });
      started.resolve(r);
      return delayed.promise;
    },
  });
  const put = await started.promise;
  const b = owner.begin(identity("two"));
  assert.ok(put.signal.aborted);
  assert.deepEqual(
    await bootstrap(b, origin, {
      send: async () =>
        Response.json({ ...profile, email: b.email, id: "p-2" }),
    }),
    { kind: "ready", profileId: "p-2" },
  );
  delayed.resolve(Response.json({}));
  await assert.rejects(a, ExpiredSession);
  assert.equal(count, 2);
});
test("binding cannot enable a mismatched, banned, unverified or incomplete account", async () => {
  const { SessionOwner } = await import("../src/browser/session");
  const { bootstrap } = await import("../src/browser/bootstrap");
  const s = new SessionOwner().begin(identity("one"));
  for (const [change, kind] of [
    [{ email: "else@example.invalid" }, "conflict"],
    [{ isBanned: true }, "denied"],
    [{ isOnboarded: false }, "onboarding"],
    [{ isOnboarded: null }, "conflict"],
  ] as const)
    assert.equal(
      (
        await bootstrap(s, origin, {
          send: async () => Response.json({ ...profile, ...change }),
        })
      ).kind,
      kind,
    );
});

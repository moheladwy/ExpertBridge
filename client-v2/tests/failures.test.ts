// J13: specific failures survive transport, reads recover boundedly, writes never replay.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deletePost, createPost } from "../src/browser/posts";
import { deleteComment, editComment } from "../src/browser/comments";
import * as comments from "../src/browser/comments";
import { ApiFailure, failureCopy } from "../src/browser/api";
import type { Session } from "../src/browser/session";

type FailuresModule = typeof import("../src/browser/failures");
async function failures(): Promise<FailuresModule | null> {
  try {
    return await import("../src/browser/failures");
  } catch {
    return null;
  }
}
const id = "424dc474-4537-4064-95d8-798dc2c80575";
const api = "http://127.0.0.1:3472";
function session(forced: boolean[] = []) {
  return {
    uid: "u",
    emailVerified: true,
    signal: new AbortController().signal,
    token: async (force = false) => (forced.push(force), "t"),
    assertCurrent() {},
  } as unknown as Session;
}
const problem = (status: number, body: unknown) => async () =>
  Response.json(body, { status });

test("a coded verification 401 is not an expired session, for posts and comments", async () => {
  const f = await failures();
  assert.ok(f, "no failure mapping module");
  if (!f) return;
  for (const remove of [deletePost, deleteComment]) {
    const verify = await remove(
      session(),
      api,
      id,
      problem(401, { status: 401, code: "account_verification_required" }),
    ).catch((e: unknown) => e);
    assert.equal(
      f.describeFailure(verify),
      "Your account needs verification before you can delete. Contact support.",
    );
    const expired = await remove(
      session(),
      api,
      id,
      problem(401, { title: "Unauthorized" }),
    ).catch((e: unknown) => e);
    assert.ok(expired instanceof ApiFailure && expired.kind === "reauth");
    assert.equal(f.describeFailure(expired), failureCopy.reauth);
  }
});

test("the API's coded 403 (#476) is verification required, not a denial or an expired session", async () => {
  const f = await failures();
  if (!f) return assert.fail("no failure mapping module");
  for (const remove of [deletePost, deleteComment]) {
    const verify = await remove(
      session(),
      api,
      id,
      problem(403, { status: 403, code: "account_verification_required" }),
    ).catch((e: unknown) => e);
    assert.ok(verify instanceof f.VerificationRequired);
    assert.equal(f.describeFailure(verify), f.verificationCopy);
    const denied = await remove(
      session(),
      api,
      id,
      problem(403, { title: "Forbidden" }),
    ).catch((e: unknown) => e);
    assert.ok(!(denied instanceof f.VerificationRequired));
    assert.ok(denied instanceof ApiFailure && denied.kind === "denied");
  }
});

test("reads recover from the API's coded unprovisioned 409 (#476) like 419; other 409s stay conflicts", async () => {
  const readThread = (
    comments as unknown as { readThread?: typeof comments.memberComments }
  ).readThread;
  if (!readThread) return assert.fail("no thread snapshot read");
  let calls = 0;
  const forced: boolean[] = [];
  const provisioning = async () =>
    ++calls < 3
      ? Response.json(
          { status: 409, code: "profile_not_provisioned" },
          { status: 409, headers: { "Retry-After": "2" } },
        )
      : Response.json([{ id, postId: id, content: "ok", replies: [] }]);
  await readThread(session(forced), api, { kind: "post", id }, provisioning);
  assert.equal(calls, 3);
  assert.equal(forced.filter(Boolean).length, 2, "token refreshed per retry");
  calls = 0;
  await assert.rejects(
    readThread(session(), api, { kind: "post", id }, async () => {
      calls++;
      return Response.json({ title: "Conflict" }, { status: 409 });
    }),
    (e: unknown) => e instanceof ApiFailure && e.kind === "conflict",
  );
  assert.equal(calls, 1, "an uncoded conflict is final");
});

test("validation problems map to the fields they name", async () => {
  const f = await failures();
  if (!f) return assert.fail("no failure mapping module");
  const error = await createPost(
    session(),
    api,
    {
      title: "How do I keep oak shelves from sagging?",
      content:
        "Two shelves, ninety centimetres wide, already bowing under the weight of books.",
    },
    [],
    problem(400, {
      title: "Validation Failed",
      errors: { Title: ["Title is already used."], Content: ["Too long."] },
    }),
  ).catch((e: unknown) => e);
  assert.ok(error instanceof f.FieldFailure);
  assert.deepEqual(
    (error as InstanceType<FailuresModule["FieldFailure"]>).fields,
    {
      title: "Title is already used.",
      content: "Too long.",
    },
  );
  const edit = await editComment(
    session(),
    api,
    id,
    "Fine",
    problem(422, { errors: { Content: ["Content contains a link."] } }),
  ).catch((e: unknown) => e);
  assert.equal(f.describeFailure(edit), "Content contains a link.");
});

test("reads recover from 419/401 a bounded number of times with a refreshed credential", async () => {
  const f = await failures();
  if (!f) return assert.fail("no failure mapping module");
  const readThread = (
    comments as unknown as { readThread?: typeof comments.memberComments }
  ).readThread;
  assert.equal(typeof readThread, "function", "no thread snapshot read");
  if (!readThread) return;
  let calls = 0;
  const forced: boolean[] = [];
  const flaky = async () =>
    ++calls < 3
      ? Response.json({}, { status: 419 })
      : Response.json([{ id, postId: id, content: "ok", replies: [] }]);
  await readThread(session(forced), api, { kind: "post", id }, flaky);
  assert.equal(calls, 3);
  assert.deepEqual(
    forced.filter(Boolean).length,
    2,
    "token refreshed per retry",
  );
  calls = 0;
  await assert.rejects(
    readThread(session(), api, { kind: "post", id }, async () => {
      calls++;
      return Response.json({}, { status: 419 });
    }),
    (e: unknown) => e instanceof ApiFailure && e.kind === "reauth",
  );
  assert.equal(calls, 3, "bounded");
  calls = 0;
  await assert.rejects(
    readThread(session(), api, { kind: "post", id }, async () => {
      calls++;
      return Response.json({}, { status: 403 });
    }),
    (e: unknown) => e instanceof ApiFailure && e.kind === "denied",
  );
  assert.equal(calls, 1, "denial is final");
});

test("writes are never replayed on 419", async () => {
  let calls = 0;
  await assert.rejects(
    deleteComment(session(), api, id, async () => {
      calls++;
      return Response.json({}, { status: 419 });
    }),
  );
  assert.equal(calls, 1);
});

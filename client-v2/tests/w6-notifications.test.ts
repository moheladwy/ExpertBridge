import { test } from "node:test";
import assert from "node:assert/strict";
import { noticeHref } from "../src/browser/inbox";
import { markRead, markAllRead } from "../src/browser/notifications";
import type { Session } from "../src/browser/session";

const id = "424dc474-4537-4064-95d8-798dc2c80575";
test("notification targets are internal routes with anchors only", () => {
  assert.equal(
    noticeHref(`/posts/${id}/#comment-${id}`),
    `/posts/${id}#comment-${id}`,
  );
  assert.equal(
    noticeHref(`/jobPostings/${id}/#comment-${id}`),
    `/job/${id}#comment-${id}`,
  );
  assert.equal(noticeHref(`/job/${id}`), `/job/${id}`);
  assert.equal(noticeHref("/profile"), "/profile");
  for (const bad of [
    "https://evil.example/home",
    "//evil.example",
    "javascript:alert(1)",
    "/login",
    "/admin",
    null,
    5,
  ])
    assert.equal(noticeHref(bad), null, String(bad));
});

test("mark read uses exact paths", async () => {
  const calls: Request[] = [];
  const send = async (req: Request) => (
    calls.push(req),
    new Response(null, { status: 204 })
  );
  const session = {
    uid: "u",
    emailVerified: true,
    signal: new AbortController().signal,
    token: async () => "t",
    assertCurrent() {},
  } as unknown as Session;
  await markRead(session, "http://127.0.0.1:3472", id, send);
  await markAllRead(session, "http://127.0.0.1:3472", send);
  assert.deepEqual(
    calls.map((c) => [c.method, new URL(c.url).pathname]),
    [
      ["PATCH", `/api/notifications/${id}/read`],
      ["PATCH", "/api/notifications"],
    ],
  );
  await assert.rejects(
    markRead(session, "http://127.0.0.1:3472", "../x", send),
  );
});

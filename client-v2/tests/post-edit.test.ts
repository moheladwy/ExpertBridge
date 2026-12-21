// J15: create and edit rules are separate at the form and transport layers.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as post from "../src/contracts/post";
import { createPost, editPost } from "../src/browser/posts";
import { ApiFailure } from "../src/browser/api";
import type { Session } from "../src/browser/session";

const id = "424dc474-4537-4064-95d8-798dc2c80575";
const session = {
  uid: "u",
  emailVerified: true,
  signal: new AbortController().signal,
  token: async () => "t",
  assertCurrent() {},
} as unknown as Session;
const api = "http://127.0.0.1:3472";
const short = { title: "Oak repair", content: "Replace cracked board" };
function recorder() {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const send = async (req: Request) => {
    const body: unknown = req.body ? await req.json() : null;
    calls.push({ method: req.method, path: new URL(req.url).pathname, body });
    return Response.json({
      id,
      title: (body as { title?: string } | null)?.title ?? "x",
      content: (body as { content?: string } | null)?.content ?? "x",
      upvotes: 0,
      downvotes: 0,
      comments: 0,
    });
  };
  return { calls, send };
}

test("a short, valid edit reaches PATCH with the trimmed text", async () => {
  const { calls, send } = recorder();
  const saved = await editPost(
    session,
    api,
    id,
    { title: "  Oak repair ", content: "Replace cracked board  " },
    send,
  );
  assert.equal(saved.title, "Oak repair");
  assert.deepEqual(calls, [
    { method: "PATCH", path: `/api/posts/${id}`, body: short },
  ]);
});

test("empty, tiny, oversize and markup edits never reach the API", async () => {
  const { calls, send } = recorder();
  for (const form of [
    { title: "", content: "Replace cracked board" },
    { title: "Oak repair", content: "   " },
    { title: "Oa", content: "Replace cracked board" },
    { title: "x".repeat(257), content: "Replace cracked board" },
    { title: "Oak repair", content: "x".repeat(5001) },
    { title: "<b>Oak</b> repair", content: "Replace cracked board" },
    { title: "Oak repair", content: "<script>alert(1)</script>" },
    { title: "Oak repair", content: "see javascript:alert(1)" },
  ])
    await assert.rejects(
      editPost(session, api, id, form, send),
      (e: unknown) => e instanceof ApiFailure && e.kind === "invalid",
      JSON.stringify(form).slice(0, 80),
    );
  assert.deepEqual(calls, []);
});

test("edit rules are separate from publish rules, which stay intact", async () => {
  const validatePostEdit = (
    post as unknown as {
      validatePostEdit?: (f: post.PostForm) => post.PostErrors;
    }
  ).validatePostEdit;
  assert.equal(typeof validatePostEdit, "function");
  assert.deepEqual(validatePostEdit?.(short), {});
  assert.deepEqual(validatePostEdit?.({ title: "", content: "" }), {
    title: "Use at least 3 characters.",
    content: "Use at least 3 characters.",
  });
  // Publishing still asks for a real question.
  assert.deepEqual(post.validatePost(short), {
    title: "Use at least 3 words.",
    content: "Use at least 10 words.",
  });
  const { calls, send } = recorder();
  await assert.rejects(createPost(session, api, short, [], send));
  assert.deepEqual(calls, []);
});

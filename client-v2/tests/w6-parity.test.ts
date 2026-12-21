import { test } from "node:test";
import assert from "node:assert/strict";
import { memberThread, projectComments } from "../src/contracts/discussion";
import { projectRelated, relatedPath } from "../src/contracts/related";
import * as comments from "../src/browser/comments";
import type { Session } from "../src/browser/session";

const id = "424dc474-4537-4064-95d8-798dc2c80575";
const child = id.slice(0, -1) + "6";

test("job threads bind to the job and carry public net votes", () => {
  const rows = projectComments(
    id,
    [
      {
        id,
        jobPostingId: id,
        content: "Is wood included?",
        upvotes: 3,
        downvotes: 1,
        replies: [
          {
            id: child,
            jobPostingId: id,
            content: "Yes",
            upvotes: 0,
            downvotes: 0,
          },
        ],
      },
    ],
    "jobPostingId",
  );
  assert.equal(rows[0].votes, 2);
  assert.equal(rows[0].replies[0].id, child);
  assert.throws(() =>
    projectComments(id, [{ id, postId: id, content: "x" }], "jobPostingId"),
  );
});

test("member thread flattens every depth with personal vote and author", () => {
  const m = memberThread([
    {
      id,
      authorId: "p1",
      content: "a",
      upvotes: 2,
      downvotes: 0,
      isUpvoted: true,
      replies: [
        {
          id: child,
          authorId: "p2",
          content: "b",
          isDownvoted: true,
          replies: [],
        },
      ],
    },
    { id: "bad" },
  ]);
  assert.equal(m.size, 2);
  assert.equal(m.get(id)?.vote, "up");
  assert.equal(m.get(child)?.vote, "down");
});

test("related lists keep internal links only and drop contact data", () => {
  assert.equal(relatedPath("similar-posts", "../x"), null);
  assert.equal(
    relatedPath("top-experts"),
    "/api/profiles/top-reputation?limit=5",
  );
  const people = projectRelated("top-experts", [
    {
      id,
      firstName: "Dina",
      lastName: "Fathy",
      email: "d@private.example",
      phoneNumber: "+20",
      reputation: 9,
    },
  ]);
  assert.deepEqual(people, [
    {
      id,
      href: "/profile/" + id,
      title: "Dina Fathy",
      by: "",
      createdAt: null,
      match: null,
      meta: "",
      reputation: 9,
    },
  ]);
  assert.doesNotMatch(JSON.stringify(people), /private|\+20/);
  assert.deepEqual(
    projectRelated(
      "similar-posts",
      [
        { postId: id, title: "Oak" },
        { postId: "x", title: "y" },
      ],
      id,
    ),
    [],
  );
  assert.equal(
    projectRelated("suggested-jobs", [
      { jobPostingId: id, title: "Shelves", area: "Maadi", budget: 850 },
    ])[0].meta,
    "Maadi · $850.00",
  );
});

test("comment requests use exact paths and bodies", async () => {
  const calls: { m: string; p: string; b: unknown }[] = [];
  const send = async (req: Request) => {
    calls.push({
      m: req.method,
      p: new URL(req.url).pathname,
      b:
        req.method === "DELETE"
          ? null
          : await req.text().then((t) => (t ? JSON.parse(t) : null)),
    });
    return new Response(
      req.method === "DELETE"
        ? null
        : JSON.stringify({ id, authorId: "p", content: "ok" }),
      {
        status: req.method === "DELETE" ? 204 : 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  const s = {
    uid: "u",
    emailVerified: true,
    signal: new AbortController().signal,
    token: async () => "t",
    assertCurrent() {},
  } as unknown as Session;
  const api = "http://127.0.0.1:3472";
  await comments.addComment(
    s,
    api,
    { kind: "job", id },
    " Is wood included? ",
    null,
    send,
  );
  await comments.addComment(s, api, { kind: "post", id }, "Yes", child, send);
  await comments.voteComment(s, api, child, "down", send);
  await comments.editComment(s, api, child, "Edited", send);
  await comments.deleteComment(s, api, child, send);
  assert.deepEqual(calls, [
    {
      m: "POST",
      p: "/api/comments",
      b: { content: "Is wood included?", jobPostingId: id },
    },
    {
      m: "POST",
      p: "/api/comments",
      b: { content: "Yes", postId: id, parentCommentId: child },
    },
    { m: "PATCH", p: `/api/comments/${child}/downvote`, b: null },
    { m: "PATCH", p: `/api/comments/${child}`, b: { content: "Edited" } },
    { m: "DELETE", p: `/api/comments/${child}`, b: null },
  ]);
  await assert.rejects(
    comments.addComment(s, api, { kind: "post", id }, "   ", null, send),
  );
  await assert.rejects(comments.voteComment(s, api, "../x", "up", send));
});

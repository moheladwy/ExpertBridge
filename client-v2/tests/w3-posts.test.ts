import { test } from "node:test";
import assert from "node:assert/strict";
import {
  projectFeedPage,
  projectFeedPost,
  mergePosts,
  orderPosts,
  applyVote,
  validatePost,
} from "../src/contracts/post";
import {
  loadFeed,
  vote,
  createPost,
  editPost,
  deletePost,
  firstCursor,
} from "../src/browser/posts";
import { ApiFailure } from "../src/browser/api";
import type { Session } from "../src/browser/session";

const A = "424dc474-4537-4064-95d8-798dc2c80575";
const B = "424dc474-4537-4064-95d8-798dc2c80576";
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: "How do I keep oak shelves from sagging?",
  content: "Two shelves",
  author: {
    id: "8f5a6c1e-1b2c-4d3e-8f90-123456789abc",
    userId: "hidden-user",
    firstName: "Nour",
    lastName: "Hassan",
    email: "x@y.z",
    jobTitle: "Interiors",
  },
  createdAt: "2026-12-20T10:00:00Z",
  upvotes: 5,
  downvotes: 1,
  comments: 2,
  isUpvoted: false,
  isDownvoted: false,
  medias: [
    {
      id: "m1",
      name: "a.png",
      type: "image/png",
      url: "https://media.example/a.png",
    },
    {
      id: "m2",
      name: "b.html",
      type: "text/html",
      url: "https://media.example/b.html",
    },
    { id: "m3", name: "c.png", type: "image/png", url: "javascript:alert(1)" },
  ],
  tags: [{ englishName: "Woodworking" }],
  relevanceScore: 0.9,
  ...extra,
});

test("feed projection keeps public fields, safe media and drops bad rows", () => {
  const page = projectFeedPage({
    posts: [row(A), { id: "bad" }, row(B, { isDownvoted: true })],
    pageInfo: {
      hasNextPage: true,
      endCursor: 0.5,
      nextIdCursor: B,
      embedding: "[1,2]",
    },
  });
  assert.equal(page.posts.length, 2);
  assert.deepEqual(
    page.posts[0].media.map((m) => m.url),
    ["https://media.example/a.png"],
  );
  assert.equal(page.posts[0].author.initials, "NH");
  assert.equal(page.posts[1].vote, "down");
  assert.deepEqual(page.next, {
    after: 0.5,
    lastIdCursor: B,
    embedding: "[1,2]",
  });
  assert.doesNotMatch(
    JSON.stringify(page),
    /hidden-user|x@y\.z|relevanceScore/,
  );
  assert.equal(
    projectFeedPage({ posts: [], pageInfo: { hasNextPage: false } }).next,
    null,
  );
  assert.throws(() => projectFeedPage({}));
});

test("merge dedupes, ordering is stable and votes toggle like the API", () => {
  const a = projectFeedPost(
    row(A, { upvotes: 1, comments: 9, createdAt: "2026-12-19T00:00:00Z" }),
  );
  const b = projectFeedPost(row(B, { upvotes: 7 }));
  const merged = mergePosts([a], [b, { ...a, upvotes: 3 }]);
  assert.deepEqual(
    merged.map((p) => [p.id, p.upvotes]),
    [
      [A, 3],
      [B, 7],
    ],
  );
  assert.deepEqual(
    orderPosts(merged, "Recent").map((p) => p.id),
    [B, A],
  );
  assert.deepEqual(
    orderPosts(merged, "Most upvoted").map((p) => p.id),
    [B, A],
  );
  assert.deepEqual(
    orderPosts(merged, "Trending").map((p) => p.id),
    [A, B],
  );
  assert.deepEqual(orderPosts(merged, "Recommended"), merged);
  const up = applyVote(b, "up");
  assert.deepEqual([up.upvotes, up.downvotes, up.vote], [8, 1, "up"]);
  const flip = applyVote(up, "down");
  assert.deepEqual([flip.upvotes, flip.downvotes, flip.vote], [7, 2, "down"]);
  const clear = applyVote(flip, "down");
  assert.deepEqual([clear.upvotes, clear.downvotes, clear.vote], [7, 1, null]);
});

test("post validation follows the C03 copy and the API validator", () => {
  assert.deepEqual(
    validatePost({
      title: "Oak shelf sag",
      content: "one two three four five six seven eight nine ten",
    }),
    {},
  );
  const bad = validatePost({ title: "Oak shelf", content: "too short" });
  assert.equal(bad.title, "Use at least 3 words.");
  assert.equal(bad.content, "Use at least 10 words.");
  assert.match(
    validatePost({ title: "Oak <b>shelf</b> sag", content: "x ".repeat(12) })
      .title!,
    /HTML/,
  );
  assert.match(
    validatePost({
      title: "Oak shelf sag",
      content: "click here " + "x ".repeat(10) + "javascript:alert(1)",
    }).content!,
    /script/,
  );
  assert.match(
    validatePost({ title: "Oak shelf sag", content: "word ".repeat(1200) })
      .content!,
    /5,000/,
  );
});

function session(): Session {
  return {
    uid: "u1",
    email: "a@example.invalid",
    emailVerified: true,
    signal: new AbortController().signal,
    token: async () => "tok",
    assertCurrent() {},
  } as unknown as Session;
}
function recorder(status: number, body: unknown) {
  const calls: Request[] = [];
  const send = async (req: Request) => {
    calls.push(req);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { calls, send };
}

test("guest feed is anonymous; next cursor carries the API page info", async () => {
  const r = recorder(200, {
    posts: [row(A)],
    pageInfo: {
      hasNextPage: true,
      endCursor: 0.4,
      nextIdCursor: A,
      embedding: "[0]",
    },
  });
  const page = await loadFeed(
    null,
    "http://127.0.0.1:3472",
    firstCursor,
    r.send,
  );
  assert.equal(r.calls[0].headers.get("authorization"), null);
  assert.equal(r.calls[0].credentials, "omit");
  assert.deepEqual(await r.calls[0].json(), { pageSize: 10, page: 1 });
  assert.deepEqual(page.cursor, {
    page: 2,
    after: 0.4,
    lastIdCursor: A,
    embedding: "[0]",
  });
  const r2 = recorder(200, { posts: [], pageInfo: { hasNextPage: false } });
  await loadFeed(session(), "http://127.0.0.1:3472", page.cursor!, r2.send);
  assert.equal(r2.calls[0].headers.get("authorization"), "Bearer tok");
  assert.deepEqual(await r2.calls[0].json(), {
    pageSize: 10,
    page: 2,
    after: 0.4,
    lastIdCursor: A,
    embedding: "[0]",
  });
});

test("writes are validated, scoped to entity ids and map failures", async () => {
  const ok = recorder(200, row(A, { isUpvoted: true }));
  assert.equal(
    (await vote(session(), "http://127.0.0.1:3472", A, "up", ok.send)).vote,
    "up",
  );
  assert.equal(new URL(ok.calls[0].url).pathname, `/api/posts/${A}/upvote`);
  assert.equal(ok.calls[0].method, "PATCH");
  await assert.rejects(
    vote(session(), "http://127.0.0.1:3472", "../users", "up", ok.send),
    (e) => e instanceof ApiFailure && e.kind === "missing",
  );
  await assert.rejects(
    createPost(
      session(),
      "http://127.0.0.1:3472",
      { title: "x", content: "y" },
      [],
      ok.send,
    ),
    ApiFailure,
  );
  const created = recorder(201, row(A));
  const form = {
    title: " Oak shelf sag ",
    content: "one two three four five six seven eight nine ten",
  };
  await createPost(
    session(),
    "http://127.0.0.1:3472",
    form,
    [{ key: B, type: "image/png" }],
    created.send,
  );
  assert.deepEqual(await created.calls[0].json(), {
    title: "Oak shelf sag",
    content: form.content,
    media: [{ key: B, type: "image/png" }],
  });
  const denied = recorder(403, {});
  await assert.rejects(
    editPost(session(), "http://127.0.0.1:3472", A, form, denied.send),
    (e) => e instanceof ApiFailure && e.kind === "denied",
  );
  await deletePost(
    session(),
    "http://127.0.0.1:3472",
    A,
    recorder(404, {}).send,
  );
  await assert.rejects(
    deletePost(session(), "http://127.0.0.1:3472", A, recorder(503, {}).send),
    (e) => e instanceof ApiFailure && e.kind === "unavailable",
  );
});

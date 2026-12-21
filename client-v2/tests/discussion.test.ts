// J12/J11: discussion order, attribution, times, reconciliation and localized topics.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as discussion from "../src/contracts/discussion";
import { projectFeedPost } from "../src/contracts/post";
import { projectJobPosting } from "../src/contracts/job";

const post = "424dc474-4537-4064-95d8-798dc2c80575";
const profile = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const cid = (n: number) => `424dc474-4537-4064-95d8-798dc2c8057${n}`;
type Helpers = {
  orderThread: (rows: unknown[], o: string) => { id: string | null }[];
  rootOf: (rows: unknown[], id: string) => string | null;
  placeComment: (
    rows: unknown[],
    row: unknown,
    parentId: string | null,
  ) => { id: string | null; replies: { id: string | null }[] }[];
};
const helpers = discussion as unknown as Partial<Helpers>;
const row = (
  n: number,
  created: string,
  up: number,
  replies: unknown[] = [],
  extra = {},
) => ({
  id: cid(n),
  postId: post,
  content: "Comment " + n,
  createdAt: created,
  lastModified: created,
  upvotes: up,
  downvotes: 0,
  author: {
    id: profile,
    userId: "hidden-user",
    firstName: "Dina",
    lastName: "Fathy",
    username: "dina_f",
    email: "dina@private.example",
  },
  replies,
  ...extra,
});
const thread = () =>
  discussion.projectComments(post, [
    row(1, "2026-12-01T10:00:00Z", 1, [
      row(5, "2026-12-01T11:00:00Z", 0),
      row(6, "2026-12-01T12:00:00Z", 0),
    ]),
    row(2, "2026-12-03T10:00:00Z", 9),
    row(3, "2026-12-02T10:00:00Z", 3, [row(7, "2026-12-02T11:00:00Z", 0)], {
      lastModified: "2026-12-04T09:00:00Z",
    }),
  ]);

test("comments carry author link, handle, exact times and an edit marker, never private fields", () => {
  const [first, , third] = thread();
  assert.deepEqual((first as unknown as { author?: unknown }).author, {
    name: "Dina Fathy",
    profileId: profile,
    handle: "dina_f",
    jobTitle: "",
  });
  assert.equal(
    (first as unknown as { createdAt?: string }).createdAt,
    "2026-12-01T10:00:00Z",
  );
  assert.equal((first as unknown as { editedAt?: string }).editedAt, null);
  assert.equal(
    (third as unknown as { editedAt?: string }).editedAt,
    "2026-12-04T09:00:00Z",
  );
  assert.doesNotMatch(JSON.stringify(thread()), /hidden-user|private/);
});

test("roots sort by newest, oldest, net votes and reply count; replies stay chronological", () => {
  assert.equal(typeof helpers.orderThread, "function", "no thread sorting");
  const order = (o: string) =>
    helpers.orderThread?.(thread(), o).map((r) => r.id);
  assert.deepEqual(order("oldest"), [cid(1), cid(3), cid(2)]);
  assert.deepEqual(order("newest"), [cid(2), cid(3), cid(1)]);
  assert.deepEqual(order("votes"), [cid(2), cid(3), cid(1)]);
  assert.deepEqual(order("replies"), [cid(1), cid(3), cid(2)]);
  assert.deepEqual(
    helpers.orderThread?.(thread(), "newest")[2],
    thread()[0],
    "replies are not reordered",
  );
});

test("fragment targets resolve to their root, including nested replies", () => {
  assert.equal(typeof helpers.rootOf, "function", "no fragment lookup");
  assert.equal(helpers.rootOf?.(thread(), cid(6)), cid(1));
  assert.equal(helpers.rootOf?.(thread(), cid(3)), cid(3));
  assert.equal(helpers.rootOf?.(thread(), cid(9)), null);
});

test("write replies reconcile into the thread without a re-read", () => {
  assert.equal(typeof helpers.placeComment, "function", "no reconciliation");
  const place = helpers.placeComment;
  if (!place) return;
  const fresh = (n: number) => ({
    ...discussion.projectComments(post, [row(n, "2026-12-05T10:00:00Z", 0)])[0],
    replies: undefined,
  });
  // A new root, a reply to a nested reply (grouped under its root), and an edit in place.
  let rows = place(thread(), fresh(8), null);
  assert.deepEqual(rows.at(-1)?.id, cid(8));
  rows = place(rows, fresh(9), cid(6));
  assert.deepEqual(
    rows[0].replies.map((r) => r.id),
    [cid(5), cid(6), cid(9)],
  );
  const edited = { ...fresh(9), content: "Edited" };
  rows = place(rows, edited, cid(6));
  assert.equal(rows[0].replies.length, 3);
  assert.equal(
    (rows[0].replies[2] as unknown as { content: string }).content,
    "Edited",
  );
});

test("topics keep every tag in the content's language", () => {
  const tags = Array.from({ length: 7 }, (_, i) => ({
    englishName: "Topic " + i,
    arabicName: "موضوع " + i,
  }));
  const base = {
    id: post,
    title: "t",
    content: "c",
    upvotes: 0,
    downvotes: 0,
    comments: 0,
    tags,
  };
  assert.equal(projectFeedPost(base).tags.length, 7);
  assert.equal(
    projectFeedPost({ ...base, language: "Arabic" }).tags[0],
    "موضوع 0",
  );
  assert.equal(
    projectJobPosting({ ...base, budget: 5, area: "Maadi", language: "ar" })
      .tags[6],
    "موضوع 6",
  );
  const edited = projectFeedPost({
    ...base,
    createdAt: "2026-12-01T10:00:00Z",
    lastModified: "2026-12-02T10:00:00Z",
  }) as unknown as { editedAt?: string };
  assert.equal(edited.editedAt, "2026-12-02T10:00:00Z");
});

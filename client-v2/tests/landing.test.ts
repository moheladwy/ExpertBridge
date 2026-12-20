import { test } from "node:test";
import assert from "node:assert/strict";
import { projectFeatured, projectJobs } from "../src/contracts/landing";

const id = "424dc474-4537-4064-95d8-798dc2c80575";

test("featured post keeps only public fields and skips invalid rows", () => {
  const out = projectFeatured({
    posts: [
      {
        id: "not-an-id",
        title: "x",
        content: "y",
        upvotes: 0,
        downvotes: 0,
        comments: 0,
      },
      {
        id,
        title: "  Oak   shelves ",
        content: "Long ".repeat(100),
        author: {
          firstName: "Nour",
          lastName: "Hassan",
          email: "private@example.invalid",
          userId: "hidden",
        },
        tags: [{ englishName: "Woodworking" }, { englishName: 5 }, {}],
        upvotes: 12,
        downvotes: 2,
        comments: 3,
        medias: [{ url: "private-object" }],
        isUpvoted: true,
      },
    ],
  });
  assert.ok(out);
  assert.equal(out.title, "Oak shelves");
  assert.equal(out.by, "Nour Hassan");
  assert.equal(out.initials, "NH");
  assert.deepEqual(out.tags, ["Woodworking"]);
  assert.equal(out.votes, 10);
  assert.ok(Array.from(out.excerpt).length <= 240);
  assert.doesNotMatch(JSON.stringify(out), /private|hidden|isUpvoted/);
});

test("anonymous author and invalid feeds", () => {
  assert.equal(
    projectFeatured({
      posts: [
        { id, title: "t", content: "c", upvotes: 1, downvotes: 0, comments: 0 },
      ],
    })?.by,
    "Community member",
  );
  assert.equal(projectFeatured({ posts: [] }), null);
  assert.throws(() => projectFeatured([]));
});

test("open jobs: at most two, valid budgets, formatted", () => {
  const job = (budget: unknown) => ({
    id,
    title: "Fit shelves",
    area: "Maadi",
    budget,
    email: "x@y.z",
  });
  const out = projectJobs({
    jobPostings: [job(-1), job("9"), job(1500), job(200), job(300)],
  });
  assert.deepEqual(out, [
    { id, title: "Fit shelves", area: "Maadi", budget: "$1,500" },
    { id, title: "Fit shelves", area: "Maadi", budget: "$200" },
  ]);
});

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
    { id, title: "Fit shelves", area: "Maadi", budget: "$1,500.00" },
    { id, title: "Fit shelves", area: "Maadi", budget: "$200.00" },
  ]);
});

// #413 L8 (judge mutation.log:1): the same 12.50 read $12.50 on the job document but $13 on
// the landing showcase and suggested jobs. Every surface uses contracts/job formatMoney.
test("L8: one budget display on detail, cards, landing, side column and discovery", async () => {
  const { formatMoney } = await import("../src/contracts/job");
  const { projectRelated } = await import("../src/contracts/related");
  for (const [budget, shown] of [
    [12.5, "$12.50"],
    [12.05, "$12.05"],
    [0.5, "$0.50"],
    [1250.75, "$1,250.75"],
    [850, "$850.00"],
  ] as const) {
    assert.equal(formatMoney(budget), shown);
    const job = { id, title: "Fit shelves", area: "Maadi", budget };
    // Landing "Open work" and the community side column.
    assert.equal(projectJobs({ jobPostings: [job] })[0].budget, shown);
    // Suggested and similar jobs.
    for (const kind of ["suggested-jobs", "similar-jobs"] as const)
      assert.equal(
        projectRelated(kind, [{ ...job, jobPostingId: id }])[0].meta,
        "Maadi · " + shown,
      );
  }
});

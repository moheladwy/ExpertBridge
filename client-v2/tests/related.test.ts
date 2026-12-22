// J26: discovery panels keep context, order experts by nonnegative reputation, and fail visibly.
import { test } from "node:test";
import assert from "node:assert/strict";
import { projectRelated, type RelatedKind } from "../src/contracts/related";
import * as related from "../src/browser/related";

const id = (n: number) => `424dc474-4537-4064-95d8-798dc2c8057${n}`;
const kinds: RelatedKind[] = [
  "similar-posts",
  "similar-jobs",
  "suggested-posts",
  "suggested-jobs",
  "suggested-experts",
  "top-experts",
];
const populated: Record<RelatedKind, unknown[]> = {
  "similar-posts": [
    {
      postId: id(1),
      title: "Sealing walnut",
      authorName: "Dina Fathy",
      createdAt: "2026-12-01T10:00:00Z",
      relevanceScore: 0.13,
    },
  ],
  "suggested-posts": [
    {
      postId: id(1),
      title: "Sealing walnut",
      authorName: "Dina Fathy",
      createdAt: "2026-12-01T10:00:00Z",
      relevanceScore: 0.4,
    },
  ],
  "similar-jobs": [
    {
      jobPostingId: id(2),
      title: "Refinish a desk",
      authorName: "Nour Hassan",
      createdAt: "2026-12-02T10:00:00Z",
      area: "Zamalek",
      budget: 120,
      relevanceScore: 0.25,
    },
  ],
  "suggested-jobs": [
    {
      jobPostingId: id(2),
      title: "Refinish a desk",
      authorName: "Nour Hassan",
      createdAt: "2026-12-02T10:00:00Z",
      area: "Zamalek",
      budget: 120,
    },
  ],
  "suggested-experts": [
    { id: id(3), firstName: "Low", reputation: 2, jobTitle: "Painter" },
    { id: id(4), firstName: "Negative", reputation: -5 },
    { id: id(5), firstName: "High", reputation: 40, email: "x@private" },
    { id: id(6), firstName: "Missing" },
  ],
  "top-experts": [
    { id: id(3), firstName: "Low", reputation: 2 },
    { id: id(5), firstName: "High", reputation: 40 },
  ],
};

test("posts and jobs keep author, date and relevance context", () => {
  const [post] = projectRelated("similar-posts", populated["similar-posts"]);
  assert.deepEqual(
    [post.by, post.createdAt, post.match],
    ["Dina Fathy", "2026-12-01T10:00:00Z", 87],
  );
  // Suggestions are not similarity results; they carry no match score.
  assert.equal(
    projectRelated("suggested-posts", populated["suggested-posts"])[0].match,
    null,
  );
  const [job] = projectRelated("similar-jobs", populated["similar-jobs"]);
  assert.deepEqual(
    [job.by, job.createdAt, job.meta, job.match, job.href],
    [
      "Nour Hassan",
      "2026-12-02T10:00:00Z",
      "Zamalek · $120.00",
      75,
      "/job/" + id(2),
    ],
  );
});

test("experts drop negative reputation and sort highest first", () => {
  const experts = projectRelated(
    "suggested-experts",
    populated["suggested-experts"],
  );
  assert.deepEqual(
    experts.map((e) => [e.title, e.reputation]),
    [
      ["High", 40],
      ["Low", 2],
      ["Missing", 0],
    ],
  );
  assert.doesNotMatch(JSON.stringify(experts), /private/);
  assert.deepEqual(
    projectRelated("top-experts", populated["top-experts"]).map((e) => e.title),
    ["High", "Low"],
  );
});

test("each of the six panels distinguishes populated, empty and failed reads", async () => {
  const loadRelated = (
    related as unknown as {
      loadRelated?: (
        session: null,
        api: string,
        kind: RelatedKind,
        id: string,
        send: (r: Request) => Promise<Response>,
      ) => Promise<unknown[]>;
    }
  ).loadRelated;
  assert.equal(typeof loadRelated, "function");
  if (!loadRelated) return;
  const api = "http://127.0.0.1:3472";
  for (const kind of kinds) {
    const paths: string[] = [];
    const send =
      (body: unknown, status = 200) =>
      async (req: Request) => {
        paths.push(new URL(req.url).pathname);
        assert.equal(req.headers.get("authorization"), null);
        return Response.json(body, { status });
      };
    const rows = await loadRelated(
      null,
      api,
      kind,
      id(9),
      send(populated[kind]),
    );
    assert.ok(rows.length > 0, kind + " populated");
    assert.deepEqual(
      await loadRelated(null, api, kind, id(9), send([])),
      [],
      kind + " empty",
    );
    for (const status of [404, 500, 503])
      await assert.rejects(
        loadRelated(null, api, kind, id(9), send({}, status)),
        kind + " " + status,
      );
    await assert.rejects(
      loadRelated(null, api, kind, id(9), send({ not: "a list" })),
      kind + " malformed",
    );
    assert.equal(paths.length, 6);
  }
});

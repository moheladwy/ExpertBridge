import { test } from "node:test";
import assert from "node:assert/strict";
import {
  projectProfile,
  projectOwnProfile,
  projectPerson,
  projectPaged,
  projectHistoryComment,
  validateProfile,
  profileBody,
  searchQuery,
  readJobFilters,
  jobFilterParams,
} from "../src/contracts/profile";
import * as profiles from "../src/browser/profiles";
import type { Session } from "../src/browser/session";

const P = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const raw = {
  id: P,
  userId: "hidden-user",
  firstName: "Dina",
  lastName: "Fathy",
  email: "dina@private.example",
  phoneNumber: "+201000000000",
  jobTitle: "Interior architect",
  bio: "I plan home libraries.",
  skills: ["Oak", "Interiors"],
  postCount: 12,
  commentCount: 46,
  postsUpvotes: 200,
  commentsUpvotes: 82,
  postsDownvotes: 1,
  commentsDownvotes: 2,
  rating: 4.8,
  ratingCount: 9,
  reputation: 120,
};

test("public profiles never carry email, phone or user ids", () => {
  const p = projectProfile(raw);
  assert.equal(p.name, "Dina Fathy");
  // Question totals stay post-only; answer votes are a separate score (J17).
  assert.equal(p.upvotes, 200);
  assert.equal(p.downvotes, 1);
  assert.equal(p.answerScore, 80);
  assert.doesNotMatch(JSON.stringify(p), /private\.example|\+2010|hidden-user/);
  // The owner's projection drops contact fields too (J1).
  assert.equal("phoneNumber" in projectOwnProfile(raw), false);
  assert.doesNotMatch(
    JSON.stringify(projectOwnProfile(raw)),
    /private\.example|\+2010/,
  );
  assert.doesNotMatch(
    JSON.stringify(projectPerson({ ...raw, rank: 1 })),
    /private\.example|\+2010/,
  );
  assert.throws(() => projectProfile({ ...raw, id: "x" }));
});

test("paged history and comments", () => {
  const page = projectPaged(
    {
      data: [
        {
          id: P,
          content: "Use a steel bar",
          postId: P,
          postTitle: "Oak",
          createdAt: "2026-12-20T00:00:00Z",
        },
        { id: "bad" },
      ],
      pagination: { currentPage: 2, pageSize: 10, totalItems: 25 },
    },
    projectHistoryComment,
  );
  assert.equal(page.rows.length, 1);
  assert.equal(page.totalPages, 3);
  assert.equal(page.page, 2);
});

test("profile validation mirrors the API", () => {
  const ok = {
    firstName: "Dina",
    lastName: "O'Neil-Fathy",
    username: "dina.f",
    jobTitle: "Architect",
    bio: "",
    skills: ["Oak", "Interiors", "oak"],
  };
  assert.deepEqual(validateProfile(ok), {});
  assert.deepEqual(profileBody(ok).skills, ["Oak", "Interiors"]);
  // A blank bio is sent as "" so the API clears it (#472).
  assert.equal(profileBody(ok).bio, "");
  assert.equal("phoneNumber" in profileBody(ok), false);
  const bad = validateProfile({
    ...ok,
    firstName: "دينا",
    username: "bad name",
    bio: "<script>x</script>",
  });
  assert.deepEqual(Object.keys(bad).sort(), ["bio", "firstName", "username"]);
  // Unclosed or spaced script tags are rejected too (CodeQL js/bad-tag-filter).
  for (const bio of ["<SCRIPT >alert(1)", "x </script >", "<script\nsrc=x>"])
    assert.ok(validateProfile({ ...ok, bio }).bio, bio);
});

test("search parameters are normalized and round-trip", () => {
  assert.equal(searchQuery("  oak\u0000  shelf "), "oak shelf");
  assert.equal(searchQuery("خشب البلوط"), "خشب البلوط");
  const f = readJobFilters(
    new URLSearchParams(
      "query=oak%20%26%20walnut&area=Maadi&minBudget=100&maxBudget=abc&isRemote=true",
    ),
  );
  assert.deepEqual(f, {
    query: "oak & walnut",
    area: "Maadi",
    minBudget: "100",
    maxBudget: "",
    isRemote: true,
  });
  assert.equal(
    jobFilterParams(f).toString(),
    "query=oak+%26+walnut&area=Maadi&minBudget=100&isRemote=true",
  );
});

test("search and profile requests encode input and stay anonymous for guests", async () => {
  const calls: Request[] = [];
  const send = async (req: Request) => {
    calls.push(req);
    return new Response(JSON.stringify([raw]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const people = await profiles.searchPeople(
    null,
    "http://127.0.0.1:3472",
    " خشب &x=1 ",
    send,
  );
  assert.equal(people.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get("query"), "خشب &x=1");
  assert.equal(u.searchParams.get("x"), null);
  assert.equal(calls[0].headers.get("authorization"), null);
  await profiles.searchJobs(
    null,
    "http://127.0.0.1:3472",
    { query: "oak", area: "", minBudget: "10", maxBudget: "", isRemote: false },
    send,
  );
  assert.equal(
    new URL(calls[1].url).search,
    "?query=oak&limit=100&isRemote=false&minBudget=10",
  );
  const session = {
    uid: "u",
    emailVerified: true,
    signal: new AbortController().signal,
    token: async () => "t",
    assertCurrent() {},
  } as unknown as Session;
  // Direct offers live with the other job requests (see j9-offers.test.ts).
  const jobs = await import("../src/browser/jobs");
  await assert.rejects(
    jobs.sendOffer(
      session,
      "http://127.0.0.1:3472",
      "bad",
      { title: "t", description: "d", area: "a", budget: "1" },
      send,
    ),
  );
});

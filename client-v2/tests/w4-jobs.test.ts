import { test } from "node:test";
import assert from "node:assert/strict";
import {
  projectJobsPage,
  projectApplication,
  projectOffer,
  projectSummary,
  nextStep,
  orderJobs,
  mergeJobs,
  validateJob,
  validateApply,
  jobBody,
} from "../src/contracts/job";
import { readMoney } from "../src/contracts/money";
import * as jobs from "../src/browser/jobs";
import { ApiFailure } from "../src/browser/api";
import type { Session } from "../src/browser/session";

const J = "424dc474-4537-4064-95d8-798dc2c80574";
const K = "424dc474-4537-4064-95d8-798dc2c80577";
const P = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const W = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const posting = (id: string, extra = {}) => ({
  id,
  title: "Build oak bookshelves",
  content: "Two oak units",
  author: {
    id: P,
    userId: "hidden",
    firstName: "Nour",
    lastName: "Hassan",
    email: "x@y.z",
  },
  createdAt: "2026-12-20T10:00:00Z",
  budget: 850,
  area: "Maadi, Cairo",
  isAppliedFor: false,
  upvotes: 1,
  downvotes: 0,
  comments: 2,
  ...extra,
});

test("job projections keep public fields and drop invalid rows", () => {
  const page = projectJobsPage({
    jobPostings: [
      posting(J),
      posting("bad"),
      posting(K, { budget: -5 }),
      posting(K, { budget: 320, area: "", isAppliedFor: true }),
    ],
    pageInfo: {
      hasNextPage: true,
      endCursor: 2,
      nextIdCursor: K,
      embedding: null,
    },
  });
  assert.deepEqual(
    page.jobs.map((j) => [j.id, j.area, j.applied]),
    [
      [J, "Maadi, Cairo", false],
      [K, "Remote", true],
    ],
  );
  assert.deepEqual(page.next, { after: 2, lastIdCursor: K, embedding: null });
  assert.doesNotMatch(JSON.stringify(page), /hidden|x@y\.z/);
  assert.deepEqual(
    orderJobs(page.jobs, "Highest budget").map((j) => j.id),
    [J, K],
  );
  assert.deepEqual(
    mergeJobs(page.jobs, [{ ...page.jobs[0], budget: 900 }]).map(
      (j) => j.budget,
    ),
    [900, 320],
  );
});

test("applications, offers and projects", () => {
  const app = projectApplication({
    id: K,
    jobPostingId: J,
    applicantId: W,
    coverLetter: "Monday",
    offeredCost: 850,
    status: "Hired",
    appliedAt: "2026-12-20T10:00:00Z",
    jobId: J,
    applicant: {
      id: W,
      userId: "u",
      firstName: "Amr",
      reputation: 4.8,
      jobsDone: 3,
    },
  });
  assert.equal(app.status, "Hired");
  assert.equal(app.applicant.name, "Amr");
  assert.equal(
    projectOffer({
      id: K,
      title: "t",
      description: "d",
      budget: 1,
      area: "",
      isAccepted: false,
      isDeclined: true,
      author: null,
      worker: null,
    }).state,
    "declined",
  );
  const job = {
    id: J,
    title: "Build",
    status: "PendingClientApproval",
    area: "Maadi",
    actualCost: 850,
    authorId: P,
    workerId: W,
    author: { id: P, firstName: "Nour" },
    worker: { id: W, firstName: "Amr" },
  };
  assert.equal(projectSummary(job, P).role, "Hirer");
  assert.equal(projectSummary(job, P).other.name, "Amr");
  assert.equal(projectSummary(job, W).role, "Worker");
  assert.throws(() => projectSummary(job, "someone-else"));
  assert.throws(() => projectSummary({ ...job, status: "Paid" }, P));
  assert.deepEqual(nextStep("Accepted", "Worker"), {
    status: "InProgress",
    label: "Start job",
  });
  assert.equal(nextStep("Accepted", "Hirer"), null);
  assert.equal(
    nextStep("InProgress", "Worker")?.status,
    "PendingClientApproval",
  );
  assert.equal(nextStep("PendingClientApproval", "Hirer")?.status, "Completed");
  assert.equal(nextStep("PendingClientApproval", "Worker"), null);
  assert.equal(nextStep("Completed", "Hirer"), null);
});

test("job and application validation", () => {
  const ok = {
    title: "Build oak bookshelves",
    budget: "$1,250.50",
    area: "",
    content: "one two three four five six seven eight nine ten",
  };
  assert.deepEqual(validateJob(ok), {});
  assert.deepEqual(jobBody(ok), {
    title: "Build oak bookshelves",
    content: ok.content,
    budget: 1250.5,
    area: "Remote",
  });
  const bad = validateJob({
    title: "Oak",
    budget: "0",
    area: "x".repeat(451),
    content: "short",
  });
  assert.deepEqual(Object.keys(bad).sort(), [
    "area",
    "budget",
    "content",
    "title",
  ]);
  assert.equal(readMoney("12.345", { min: 0, max: 1e6 }).ok, false);
  assert.equal(readMoney("abc", { min: 0, max: 1e6 }).ok, false);
  assert.deepEqual(validateApply({ offeredCost: "0", coverLetter: "" }), {});
  assert.ok(validateApply({ offeredCost: "-1", coverLetter: "" }).offeredCost);
  assert.ok(
    validateApply({ offeredCost: "5", coverLetter: "x".repeat(1001) })
      .coverLetter,
  );
});

const session = {
  uid: "u1",
  emailVerified: true,
  signal: new AbortController().signal,
  token: async () => "tok",
  assertCurrent() {},
} as unknown as Session;
function recorder(status: number, body: unknown) {
  const calls: Request[] = [];
  return {
    calls,
    send: async (req: Request) => {
      calls.push(req);
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    },
  };
}
const api = "http://127.0.0.1:3472";

test("job API calls use exact paths, bodies and failure mapping", async () => {
  const r = recorder(200, {});
  await jobs.apply(
    session,
    api,
    J,
    { offeredCost: "850", coverLetter: " Monday " },
    r.send,
  );
  assert.equal(new URL(r.calls[0].url).pathname, `/api/jobpostings/${J}/apply`);
  assert.deepEqual(await r.calls[0].json(), {
    jobPostingId: J,
    offeredCost: 850,
    coverLetter: "Monday",
  });
  await jobs.decideApplication(session, api, K, "accept", r.send);
  assert.equal(
    new URL(r.calls[1].url).pathname,
    `/api/jobs/applications/${K}/accept`,
  );
  assert.equal(r.calls[1].method, "PATCH");
  const o = recorder(200, {
    id: K,
    title: "t",
    description: "d",
    budget: 1,
    area: "A",
    isAccepted: false,
    isDeclined: true,
  });
  assert.equal(
    (await jobs.declineOffer(session, api, K, o.send)).state,
    "declined",
  );
  assert.deepEqual(await o.calls[0].json(), { status: "declined" });
  const list = recorder(200, [
    { id: K, title: "t", description: "d", budget: 1, area: "A" },
    { id: "bad" },
  ]);
  assert.equal((await jobs.offers(session, api, "sent", list.send)).length, 1);
  assert.equal(new URL(list.calls[0].url).pathname, "/api/jobs/offers");
  await assert.rejects(
    jobs.readJob(null, api, "../x", r.send),
    (e) => e instanceof ApiFailure && e.kind === "missing",
  );
  await assert.rejects(
    jobs.applications(session, api, J, recorder(403, {}).send),
    (e) => e instanceof ApiFailure && e.kind === "denied",
  );
  const apps = recorder(200, [
    {
      id: K,
      jobPostingId: J,
      applicantId: W,
      offeredCost: 1,
      status: "Pending",
      appliedAt: null,
    },
    {
      id: W,
      jobPostingId: K,
      applicantId: W,
      offeredCost: 1,
      status: "Pending",
      appliedAt: null,
    },
  ]);
  assert.equal(
    (await jobs.applications(session, api, J, apps.send)).length,
    1,
    "Rows for other postings are ignored",
  );
  await jobs.deleteJob(session, api, J, recorder(404, {}).send);
  const adv = recorder(200, {
    id: J,
    title: "b",
    status: "InProgress",
    area: "A",
    actualCost: 1,
    authorId: P,
    workerId: W,
  });
  assert.equal(
    (await jobs.advanceProject(session, api, J, "InProgress", W, adv.send))
      .status,
    "InProgress",
  );
  assert.deepEqual(await adv.calls[0].json(), { status: "InProgress" });
});

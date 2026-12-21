// #413 J8: applicant decisions fail closed, compare bids and open the project the API returned.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as jobs from "../src/browser/jobs";
import { ApiFailure } from "../src/browser/api";
import type { Session } from "../src/browser/session";
import {
  budgetDelta,
  orderApplications,
  projectApplication,
} from "../src/contracts/job";

const J = "424dc474-4537-4064-95d8-798dc2c80574";
const K = "424dc474-4537-4064-95d8-798dc2c80577";
const PROJECT = "424dc474-4537-4064-95d8-798dc2c80575";
const W = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const api = "http://127.0.0.1:3472";
const session = {
  uid: "u1",
  emailVerified: true,
  signal: new AbortController().signal,
  token: async () => "tok",
  assertCurrent() {},
} as unknown as Session;
const row = (extra: Record<string, unknown> = {}) => ({
  id: K,
  jobPostingId: J,
  applicantId: W,
  offeredCost: 800,
  status: "Pending",
  appliedAt: "2026-12-20T10:00:00Z",
  jobId: null,
  jobAvailable: false,
  applicant: { id: W, userId: "u", firstName: "Amr", reputation: 7 },
  ...extra,
});

test("unknown or inconsistent statuses fail closed instead of becoming Pending", () => {
  assert.equal(projectApplication(row()).status, "Pending");
  assert.equal(
    projectApplication(row({ status: "Withdrawn" })).status,
    "Unknown",
  );
  assert.equal(
    projectApplication(row({ status: undefined })).status,
    "Unknown",
  );
  assert.equal(
    projectApplication(row({ status: "Pending", jobId: PROJECT })).status,
    "Unknown",
    "a linked project contradicts Pending",
  );
  assert.equal(projectApplication(row({ status: "Hired" })).status, "Unknown");
});

test("a hired row links only when the API reports the project available", () => {
  const hired = (jobAvailable: unknown) =>
    projectApplication(row({ status: "Hired", jobId: PROJECT, jobAvailable }));
  assert.deepEqual(
    [hired(true).jobAvailable, hired(true).jobId],
    [true, PROJECT],
  );
  assert.equal(hired(false).jobAvailable, false);
  assert.equal(hired(undefined).jobAvailable, false);
});

test("applicant context is the API's own: reputation, profile link, no synthesized ratings", () => {
  const a = projectApplication(row());
  assert.equal(a.applicant.reputation, 7);
  assert.equal(a.applicant.profileId, W);
  assert.ok(
    !("jobsDone" in a.applicant),
    "work history is not supplied by the API",
  );
  const bare = projectApplication(
    row({ applicant: { id: W, firstName: "Amr" } }),
  );
  assert.equal(bare.applicant.reputation, null);
});

test("bid and date ordering with the budget difference", () => {
  const at = (h: number) => `2026-12-20T${String(h).padStart(2, "0")}:00:00Z`;
  const rows = [
    projectApplication(row({ id: J, offeredCost: 900, appliedAt: at(9) })),
    projectApplication(row({ id: K, offeredCost: 700, appliedAt: at(8) })),
    projectApplication(row({ id: W, offeredCost: 700, appliedAt: at(11) })),
    projectApplication(
      row({ id: PROJECT, offeredCost: 800, appliedAt: at(10) }),
    ),
  ];
  const ids = (o: Parameters<typeof orderApplications>[1]) =>
    orderApplications(rows, o).map((r) => r.id);
  assert.deepEqual(ids("Lowest bid"), [W, K, PROJECT, J]);
  assert.deepEqual(ids("Highest bid"), [J, PROJECT, W, K]);
  assert.deepEqual(ids("Newest"), [W, PROJECT, J, K]);
  assert.deepEqual(ids("Oldest"), [K, J, PROJECT, W]);
  assert.equal(budgetDelta(800, 850), "$50.00 (6%) under budget");
  assert.equal(budgetDelta(935, 850), "$85.00 (10%) over budget");
  assert.equal(budgetDelta(850, 850), "Matches the budget");
  assert.equal(budgetDelta(0.1 + 0.2, 0.3), "Matches the budget");
});

test("hiring returns the created project ID from the JobResponse; rejecting returns none", async () => {
  const calls: Request[] = [];
  const reply = (status: number, body: unknown) => async (req: Request) => {
    calls.push(req);
    return status === 204
      ? new Response(null, { status })
      : Response.json(body, { status });
  };
  assert.deepEqual(
    await jobs.decideApplication(
      session,
      api,
      K,
      "accept",
      reply(200, { id: PROJECT }),
    ),
    { projectId: PROJECT },
  );
  assert.equal(
    new URL(calls[0].url).pathname,
    `/api/jobs/applications/${K}/accept`,
  );
  assert.deepEqual(
    await jobs.decideApplication(
      session,
      api,
      K,
      "accept",
      reply(200, { id: "../x" }),
    ),
    { projectId: null },
    "an unusable ID is never turned into a link",
  );
  assert.deepEqual(
    await jobs.decideApplication(session, api, K, "reject", reply(204, null)),
    { projectId: null },
  );
  await assert.rejects(
    jobs.decideApplication(session, api, K, "reject", reply(409, {})),
    (e) => e instanceof ApiFailure && e.kind === "conflict",
  );
  await assert.rejects(
    jobs.decideApplication(session, api, K, "accept", reply(409, {})),
    (e) => e instanceof ApiFailure && e.kind === "conflict",
  );
});

// #413 J27: projects show the API's payment truth and file finished, declined and cancelled work apart.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SessionOwner } from "../src/browser/session";
import {
  paymentLabel,
  projectFolder,
  projectStatuses,
  projectSummary,
} from "../src/contracts/job";

const id = "424dc474-4537-4064-95d8-798dc2c80575";
const chatId = "1c16c943-c82b-4651-9e00-865ab46cc4dd";
const H = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const W = "8f5a6c1e-1b2c-4d3e-8f90-123456789abd";
const job = (extra: Record<string, unknown> = {}) => ({
  id,
  chatId,
  title: "Build oak bookshelves",
  description: "Two oak units with installation.",
  status: "InProgress",
  area: "Maadi",
  actualCost: 850,
  isPaid: true,
  startedAt: "2026-12-01T09:00:00Z",
  endedAt: null,
  authorId: H,
  workerId: W,
  author: { id: H, firstName: "Nour", lastName: "Hassan" },
  worker: { id: W, firstName: "Amr", lastName: "Salem" },
  ...extra,
});

test("completed, declined and cancelled projects land in distinct folders", () => {
  const folders = Object.fromEntries(
    projectStatuses.map((s) => [s, projectFolder(s)]),
  );
  assert.deepEqual(folders, {
    Offered: "active",
    Accepted: "active",
    InProgress: "active",
    PendingClientApproval: "active",
    Completed: "completed",
    Declined: "closed",
    Cancelled: "closed",
  });
});

test("payment, description, start date and counterpart come from JobResponse for both roles", () => {
  const hirer = projectSummary(job(), H);
  assert.equal(hirer.role, "Hirer");
  assert.equal(hirer.other.name, "Amr Salem");
  assert.equal(hirer.other.profileId, W);
  assert.equal(hirer.paid, true);
  assert.equal(hirer.description, "Two oak units with installation.");
  assert.equal(hirer.startedAt, "2026-12-01T09:00:00Z");
  assert.equal(hirer.endedAt, null);
  const worker = projectSummary(job({ isPaid: false }), W);
  assert.equal(worker.role, "Worker");
  assert.equal(worker.other.name, "Nour Hassan");
  assert.equal(worker.paid, false);
  const unstated = projectSummary(job({ isPaid: undefined }), W);
  assert.equal(unstated.paid, null);
  assert.deepEqual([true, false, null].map(paymentLabel), [
    "Paid",
    "Not paid",
    "Payment status unavailable",
  ]);
});

test("the project detail read carries the same facts for hirer and worker", async () => {
  const { projectStore } = await import("../src/browser/project-store");
  const owner = new SessionOwner();
  const user = {
    uid: "one",
    email: "one@example.invalid",
    emailVerified: true,
    getIdToken: async () => "t",
  };
  try {
    for (const [profileId, other, paid] of [
      [H, "Amr Salem", true],
      [W, "Nour Hassan", false],
    ] as const) {
      const store = projectStore(
        owner.begin(user),
        "https://w1.example.invalid",
        profileId,
        async () =>
          Response.json(
            job({
              isPaid: paid,
              status: "Completed",
              endedAt: "2026-12-10T09:00:00Z",
            }),
          ),
      );
      const p = await store.load(id);
      assert.equal(p.kind, "ready");
      if (p.kind !== "ready") continue;
      assert.equal(p.chatId, chatId);
      assert.equal(p.paid, paid);
      assert.equal(p.description, "Two oak units with installation.");
      assert.equal(p.startedAt, "2026-12-01T09:00:00Z");
      assert.equal(p.endedAt, "2026-12-10T09:00:00Z");
      assert.equal(p.other.name, other);
      assert.equal(p.status, "Completed");
    }
  } finally {
    owner.clear();
  }
});

// #413 J33: editing a job never rewrites fields the owner did not change.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as jobs from "../src/browser/jobs";
import { ApiFailure } from "../src/browser/api";
import type { Session } from "../src/browser/session";
import { projectJobPosting } from "../src/contracts/job";

const J = "424dc474-4537-4064-95d8-798dc2c80574";
const P = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const api = "http://127.0.0.1:3472";
const session = {
  uid: "u1",
  emailVerified: true,
  signal: new AbortController().signal,
  token: async () => "tok",
  assertCurrent() {},
} as unknown as Session;
const content = "one two three four five six seven eight nine ten";
// 121 and 450 characters: just past the old display cap, and the API maximum.
const area121 =
  "Building 7, " + "Street ".repeat(15) + "Maadi, Cairo".slice(0, 4);
const area450 = (
  "Villa 12, Road 9, Maadi, Cairo, Egypt. " + "x".repeat(450)
).slice(0, 450);
assert.equal(area121.length, 121);
assert.equal(area450.length, 450);
const posting = (area: string) => ({
  id: J,
  title: "Build oak bookshelves",
  content,
  author: { id: P, firstName: "Nour" },
  budget: 850,
  area,
});

/** The editor's starting values exactly as job-form builds them from the loaded job. */
function editorValues(area: string) {
  const job = projectJobPosting(posting(area));
  return {
    title: job.title,
    budget: String(job.budget),
    area: job.areaValue,
    content: job.content,
  };
}

test("the loaded job keeps its exact location for editing; only the display is summarized", () => {
  for (const area of [area121, area450]) {
    const job = projectJobPosting(posting(area));
    assert.equal(job.areaValue, area);
    assert.equal(Array.from(job.area).length, 120);
    assert.ok(job.area.endsWith("…"), "a shortened display is marked");
  }
  const remote = projectJobPosting(posting(""));
  assert.deepEqual([remote.area, remote.areaValue], ["Remote", ""]);
  assert.throws(() => projectJobPosting(posting("x".repeat(451))));
});

test("unrelated edits send only the changed field and preserve 121- and 450-character areas", async () => {
  for (const area of [area121, area450]) {
    const initial = editorValues(area);
    const calls: Request[] = [];
    await jobs.editJob(
      session,
      api,
      J,
      initial,
      { ...initial, budget: "900" },
      async (req) => {
        calls.push(req);
        return Response.json(posting(area));
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "PATCH");
    assert.deepEqual(await calls[0].json(), { budget: 900 });
  }
});

test("an area edit sends the exact value; invalid lengths and no-op edits send nothing", async () => {
  const initial = editorValues(area121);
  const calls: Request[] = [];
  const send = async (req: Request) => {
    calls.push(req);
    return Response.json(posting(area450));
  };
  await jobs.editJob(
    session,
    api,
    J,
    initial,
    { ...initial, area: area450 },
    send,
  );
  assert.deepEqual(await calls[0].json(), { area: area450 });
  await assert.rejects(
    jobs.editJob(
      session,
      api,
      J,
      initial,
      { ...initial, area: area450 + "x" },
      send,
    ),
    (e) => e instanceof ApiFailure && e.kind === "invalid",
  );
  assert.equal(
    await jobs.editJob(session, api, J, initial, { ...initial }, send),
    null,
  );
  assert.equal(
    calls.length,
    1,
    "neither the invalid nor the empty edit was sent",
  );
});

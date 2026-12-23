// #413 J9: offer folders, the dedicated accept endpoint and the API's offer limits.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as jobs from "../src/browser/jobs";
import { ApiFailure } from "../src/browser/api";
import type { Session } from "../src/browser/session";
import { offerFolder, projectOffer, validateOffer } from "../src/contracts/job";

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

test("bare /offers is the hirer's Sent folder; Received is explicit", () => {
  assert.equal(offerFolder(null), "sent");
  assert.equal(offerFolder("sent"), "sent");
  assert.equal(offerFolder("received"), "received");
  assert.equal(offerFolder("Received"), "sent");
});

test("accepting uses PATCH /jobs/offers/{id}/accept and returns the created project", async () => {
  const calls: Request[] = [];
  const result = await jobs.acceptOffer(session, api, K, async (req) => {
    calls.push(req);
    return Response.json({ id: PROJECT, chatId: K, title: "Shelves" });
  });
  assert.deepEqual(result, { projectId: PROJECT });
  assert.equal(calls[0].method, "PATCH");
  assert.equal(new URL(calls[0].url).pathname, `/api/jobs/offers/${K}/accept`);
  assert.equal(await calls[0].text(), "", "the accept endpoint takes no body");
  await assert.rejects(
    jobs.acceptOffer(session, api, K, async () =>
      Response.json({}, { status: 400 }),
    ),
    (e) => e instanceof ApiFailure && e.kind === "invalid",
  );
});

test("declining still uses the status endpoint", async () => {
  const calls: Request[] = [];
  const offer = await jobs.declineOffer(session, api, K, async (req) => {
    calls.push(req);
    return Response.json({
      id: K,
      title: "t",
      description: "d",
      budget: 1,
      area: "A",
      isDeclined: true,
    });
  });
  assert.equal(offer.state, "declined");
  assert.equal(new URL(calls[0].url).pathname, `/api/jobs/offers/${K}/status`);
  assert.deepEqual(await calls[0].json(), { status: "declined" });
});

test("offer limits follow CreateJobOfferRequestValidator: 500 title, 1000 description, 450 area", () => {
  const ok = { title: "t", description: "d", area: "Maadi", budget: "10" };
  assert.deepEqual(validateOffer(ok), {});
  assert.deepEqual(
    validateOffer({
      ...ok,
      title: "t".repeat(500),
      description: "d".repeat(1000),
      area: "a".repeat(450),
    }),
    {},
  );
  assert.deepEqual(
    Object.keys(
      validateOffer({
        title: "t".repeat(501),
        description: "d".repeat(1001),
        area: "a".repeat(451),
        budget: "12,50",
      }),
    ).sort(),
    ["area", "budget", "description", "title"],
  );
  assert.deepEqual(
    Object.keys(
      validateOffer({ title: " ", description: "", area: "", budget: "" }),
    ).sort(),
    ["area", "budget", "description", "title"],
  );
  // A 500-character offer title is shown whole, not cut at the posting limit of 256.
  const long = projectOffer({
    id: K,
    title: "t".repeat(500),
    description: "d",
    budget: 1,
    area: "A",
  });
  assert.equal(long.title.length, 500);
});

test("an accepted offer carries its project ID; anything else has none (#479)", () => {
  const project = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
  const base = { id: K, title: "t", description: "d", budget: 1, area: "A" };
  assert.equal(
    projectOffer({ ...base, isAccepted: true, jobId: project }).jobId,
    project,
  );
  assert.equal(projectOffer({ ...base, isAccepted: true }).jobId, null);
  assert.equal(projectOffer({ ...base, jobId: "../admin" }).jobId, null);
});

test("the typed location is sent as-is: no area ID is invented (#467)", async () => {
  const calls: Request[] = [];
  const send = async (req: Request) => {
    calls.push(req);
    return Response.json({
      id: K,
      title: "Plan a library",
      description: "Oak shelving",
      budget: 1200,
      area: "Maadi, Cairo",
    });
  };
  const form = {
    title: " Plan a library ",
    description: "Oak shelving",
    area: " Maadi, Cairo ",
    budget: "1,200",
  };
  await jobs.sendOffer(session, api, W, form, send);
  assert.deepEqual(await calls[0].json(), {
    title: "Plan a library",
    description: "Oak shelving",
    area: "Maadi, Cairo",
    budget: 1200,
    workerId: W,
  });
  await assert.rejects(
    jobs.sendOffer(session, api, W, { ...form, title: "t".repeat(501) }, send),
    (e) => e instanceof ApiFailure && e.kind === "invalid",
  );
  assert.equal(calls.length, 1);
});

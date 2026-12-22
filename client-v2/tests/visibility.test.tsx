// #413 K5 / J31: every post and job surface shows an item only after an affirmative public
// visibility proof that started after the surface mounted; cached rows are never proof.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import * as React from "react";
import { JSDOM } from "jsdom";

process.env.NEXT_PUBLIC_API_URL = "https://api.example.invalid";
const { window } = new JSDOM(
  "<!doctype html><html lang='en'><head></head><body></body></html>",
  { url: "http://localhost/jobs" },
);
Object.assign(globalThis, { window, self: window, document: window.document });

const job = "11111111-2222-4333-8444-555555555555";
const other = "11111111-2222-4333-8444-555555555556";
const post = "424dc474-4537-4064-95d8-798dc2c80575";

type Answer =
  { status: number; body?: string; headers?: Record<string, string> } | "drop";
let answers = new Map<string, Answer | Promise<Answer>>();
let calls: { url: string; auth: string | null }[] = [];
const realFetch = globalThis.fetch;
// "Retry now": these cases test the verdicts, not the queue's Retry-After pause (tested below).
const now = { "Retry-After": "0" };
beforeEach(async () => {
  answers = new Map();
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const req = input as Request;
    const url = new URL(req.url);
    calls.push({ url: url.pathname, auth: req.headers.get("authorization") });
    const answer = await (answers.get(url.pathname) ?? { status: 404 });
    if (answer === "drop") throw new TypeError("network");
    return new Response(answer.body ?? "[]", {
      status: answer.status,
      headers: answer.headers,
    });
  }) as typeof fetch;
  (await import("../src/browser/visibility")).resetVisibility();
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  (await import("@testing-library/react")).cleanup();
});
const comments = (kind: "post" | "job", id: string) =>
  kind === "post"
    ? `/api/posts/${id}/comments`
    : `/api/jobPostings/${id}/comments`;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** A guest AccessProvider: the gate is viewer-independent and reads anonymously. */
async function guest(children: React.ReactNode) {
  const { AccessProvider } = await import("../src/features/access");
  const load = async () => ({
    watchAccess: ((publish: (state: unknown) => void) => {
      queueMicrotask(() => publish({ kind: "guest" }));
      return { dispose() {} };
    }) as never,
  });
  return <AccessProvider load={load}>{children}</AccessProvider>;
}

test("the proof is the anonymous comment read: 200 visible, 403/401 denied, 404 missing, else unknown", async () => {
  const v = await import("../src/browser/visibility");
  const api = process.env.NEXT_PUBLIC_API_URL!;
  const cases: [Answer, string][] = [
    [{ status: 200, body: "[]" }, "visible"],
    [{ status: 403 }, "denied"],
    [{ status: 401 }, "denied"],
    [{ status: 404 }, "missing"],
    [{ status: 429 }, "unknown"],
    [{ status: 503 }, "unknown"],
    [{ status: 200, body: "{not json" }, "unknown"],
    [{ status: 200, body: "{}" }, "unknown"],
    ["drop", "unknown"],
  ];
  for (const [answer, verdict] of cases) {
    answers.set(comments("job", job), answer);
    assert.equal(
      await v.readVisibility("job", job, api),
      verdict,
      JSON.stringify(answer),
    );
  }
  answers.set(comments("post", post), { status: 200 });
  assert.equal(await v.readVisibility("post", post, api), "visible");
  assert.equal(await v.readVisibility("job", "not-a-guid", api), "missing");
  // Never the viewer's bearer: public visibility is the anonymous answer.
  assert.ok(calls.every((c) => c.auth === null));
  assert.deepEqual(
    [...new Set(calls.map((c) => c.url))],
    [comments("job", job), comments("post", post)],
  );
});

test("an earlier proof never counts for a surface mounted later (the cached row on Back)", async () => {
  const v = await import("../src/browser/visibility");
  const api = process.env.NEXT_PUBLIC_API_URL!;
  answers.set(comments("job", job), { status: 200 });
  const first = v.visibilityMark();
  assert.equal(
    await v.proveVisible("job", job, api, { since: first }),
    "visible",
  );
  assert.equal(v.proofOf("job", job, first), "visible");
  // The job is revoked; a remount (Back) has a later mark and must ask again.
  answers.set(comments("job", job), { status: 403 });
  const back = v.visibilityMark();
  assert.equal(v.proofOf("job", job, back), null);
  assert.equal(
    await v.proveVisible("job", job, api, { since: back }),
    "denied",
  );
  assert.equal(v.proofOf("job", job, back), "denied");
  // Overlapping surfaces of one mount share a check instead of repeating it.
  answers.set(comments("job", other), { status: 200 });
  const mark = v.visibilityMark();
  await Promise.all([
    v.proveVisible("job", other, api, { since: mark }),
    v.proveVisible("job", other, api, { since: mark }),
  ]);
  assert.equal(calls.filter((c) => c.url === comments("job", other)).length, 1);
  // A post list read vouches only for surfaces mounted before it started.
  const before = v.visibilityMark();
  const since = v.visibilityMark();
  v.vouch("post", [post], since);
  assert.equal(v.proofOf("post", post, before), "visible");
  assert.equal(v.proofOf("post", post, v.visibilityMark()), null);
});

function JobList({ ids }: { ids: string[] }) {
  // Loaded lazily so the module sees the jsdom globals.
  const { useProven, ProofNotice } = visibilityModule!;
  const proven = useProven("job", ids);
  return (
    <div>
      {ids
        .filter((id) => proven.has(id))
        .map((id) => (
          <article key={id}>Job {id}</article>
        ))}
      <p>{proven.pending ? "checking" : "settled"}</p>
      <ProofNotice proven={proven} one="job" many="jobs" />
    </div>
  );
}
let visibilityModule: typeof import("../src/features/visibility") | null = null;

test("lists withhold every job until proven and drop denied, missing and unconfirmed ones (feed, search, discovery)", async () => {
  visibilityModule = await import("../src/features/visibility");
  const { act, fireEvent, render, screen } =
    await import("@testing-library/react");
  const held = deferred<Answer>();
  answers.set(comments("job", job), held.promise);
  answers.set(comments("job", other), { status: 403 });
  render(await guest(<JobList ids={[job, other]} />));
  await screen.findByText("checking");
  // The cached rows are in hand, but nothing is shown before the proof.
  assert.equal(screen.queryByText(/^Job /), null);
  await act(async () => {
    held.resolve({ status: 503, headers: now });
    await held.promise;
  });
  await screen.findByText("settled");
  assert.equal(screen.queryByText(/^Job /), null);
  screen.getByText("1 job could not be confirmed as public, so it is hidden.");
  // Retry starts a new check; an affirmative answer reveals only that job.
  answers.set(comments("job", job), { status: 200 });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText(`Job ${job}`);
  assert.equal(screen.queryByText(`Job ${other}`), null);
  assert.equal(screen.queryByText(/could not be confirmed/), null);
});

test("a remounted list re-proves its cached rows: revocation between visits hides the job", async () => {
  visibilityModule = await import("../src/features/visibility");
  const { render, screen, cleanup } = await import("@testing-library/react");
  answers.set(comments("job", job), { status: 200 });
  render(await guest(<JobList ids={[job]} />));
  await screen.findByText(`Job ${job}`);
  cleanup();
  // The judge's back.log: the same rows come back from the warm cache after a 403.
  answers.set(comments("job", job), { status: 403 });
  render(await guest(<JobList ids={[job]} />));
  await screen.findByText("settled");
  assert.equal(screen.queryByText(`Job ${job}`), null);
  assert.equal(calls.filter((c) => c.url === comments("job", job)).length, 2);
});

async function documentFor(kind: "post" | "job", id: string, token: string) {
  const { ProofGate } = await import("../src/features/visibility");
  return guest(
    <ProofGate kind={kind} id={id} token={token} self={`/${kind}/${id}`}>
      <title>{`Secret ${kind} title · ExpertBridge`}</title>
      <meta name="description" content={`Secret ${kind} description`} />
      <h1>Secret {kind} body</h1>
    </ProofGate>,
  );
}
const leaked = (kind: string) =>
  document.documentElement.outerHTML.includes(`Secret ${kind}`);

for (const kind of ["job", "post"] as const) {
  const id = kind === "job" ? job : post;
  test(`${kind}: a restored document withholds body, title and description until a new proof (soft Back)`, async () => {
    const { act, render, screen, cleanup } =
      await import("@testing-library/react");
    const token = "token-" + kind;
    // The first mount of a token is the document the server just proved: no extra read.
    render(await documentFor(kind, id, token));
    await screen.findByText(`Secret ${kind} body`);
    assert.equal(calls.length, 0);
    cleanup();
    // Restored from the router cache after revocation (judge back.log: comments 403).
    const held = deferred<Answer>();
    answers.set(comments(kind, id), held.promise);
    render(await documentFor(kind, id, token));
    await screen.findByText(`Checking this ${kind}…`);
    assert.ok(!leaked(kind), "pending restore leaked the cached document");
    assert.match(document.title, new RegExp(`unavailable · ExpertBridge`, "i"));
    await act(async () => {
      held.resolve({ status: 403 });
      await held.promise;
    });
    await screen.findByText(`This ${kind} is restricted.`);
    assert.ok(!leaked(kind), "denied restore leaked the cached document");
    assert.ok(calls.every((c) => c.auth === null));
    cleanup();
    // Missing on another visit, then visible again: only an affirmative answer shows it.
    answers.set(comments(kind, id), { status: 404 });
    render(await documentFor(kind, id, token));
    await screen.findByText(`This ${kind} no longer exists.`);
    assert.ok(!leaked(kind));
    cleanup();
    answers.set(comments(kind, id), { status: 429, headers: now });
    render(await documentFor(kind, id, token));
    await screen.findByText(
      `We couldn’t confirm this ${kind} is still public.`,
    );
    assert.ok(!leaked(kind));
    answers.set(comments(kind, id), { status: 200 });
    await act(async () => {
      screen.getByRole("button", { name: "Try again" }).click();
    });
    await screen.findByText(`Secret ${kind} body`);
    assert.equal(document.title, `Secret ${kind} title · ExpertBridge`);
  });

  // #413 (CI run 50904085006, attempt 2): restoration was decided by the token alone, so a
  // payload the router restored on Back whose token this tab had never committed (a cache entry
  // written after the visit) was trusted as the server's fresh proof and shown until a later
  // denial. Any mount while a history traversal renders is a restoration.
  test(`${kind}: a document mounted during Back or Forward is re-proven even if its token was never shown`, async () => {
    const { act, render, screen, cleanup } =
      await import("@testing-library/react");
    const v = await import("../src/browser/visibility");
    const navigation = new window.EventTarget();
    const go = (navigationType: string) =>
      navigation.dispatchEvent(
        Object.assign(new window.Event("navigate"), { navigationType }),
      );
    Object.assign(window, { navigation });
    try {
      v.historyTraversal();
      go("traverse");
      const held = deferred<Answer>();
      answers.set(comments(kind, id), held.promise);
      render(await documentFor(kind, id, "never-shown-" + kind));
      await screen.findByText(`Checking this ${kind}…`);
      assert.ok(!leaked(kind), "restored payload shown before a new proof");
      await act(async () => {
        held.resolve({ status: 403 });
        await held.promise;
      });
      await screen.findByText(`This ${kind} is restricted.`);
      assert.ok(!leaked(kind));
      cleanup();
      // The router commits the restored page with a history write; a later forward navigation
      // renders the server's fresh proof at once, without another read.
      go("replace");
      const before = calls.length;
      render(await documentFor(kind, id, "forward-" + kind));
      await screen.findByText(`Secret ${kind} body`);
      assert.equal(calls.length, before);
    } finally {
      delete (window as { navigation?: EventTarget }).navigation;
      v.historyTraversal();
    }
  });
}

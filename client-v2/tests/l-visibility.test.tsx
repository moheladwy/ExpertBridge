// #413 L1, L2 and judge-3 §4: fresh visibility proof per restoration and per result attempt,
// server-equivalent proof validation, newer denials override server-proven content, and a proof
// queue that checks only what is shown (plus a short lookahead), in order, cancels obsolete work
// and honours Retry-After. Counterexamples: judge3-scratch/surfaces.log and budget.log.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import * as React from "react";
import { JSDOM } from "jsdom";

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><head></head><body></body></html>",
  { url: "http://localhost/jobs", pretendToBeVisual: true },
);
Object.assign(globalThis, {
  window,
  self: window,
  document: window.document,
  location: window.location,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
});
Object.assign(process.env, {
  NEXT_PUBLIC_API_URL: "https://api.example.invalid",
  NEXT_PUBLIC_MEDIA_ORIGIN: "https://storage.example.invalid",
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
});
const api = "https://api.example.invalid";

const job = "11111111-2222-4333-8444-555555555555";
const other = "11111111-2222-4333-8444-555555555556";
const post = "424dc474-4537-4064-95d8-798dc2c80575";
const row = "424dc474-4537-4064-95d8-798dc2c80576";
const reply = "424dc474-4537-4064-95d8-798dc2c80577";
const many = (n: number) =>
  Array.from(
    { length: n },
    (_, i) => "8f5a6c1e-1b2c-4d3e-8f90-" + String(i).padStart(12, "0"),
  );
const proofPath = (kind: "post" | "job", id: string) =>
  kind === "post"
    ? `/api/posts/${id}/comments`
    : `/api/jobPostings/${id}/comments`;

type Call = {
  method: string;
  path: string;
  auth: string | null;
  sent: number;
  done?: number;
  status?: number;
  aborted?: boolean;
};
let calls: Call[] = [];
let inFlight = 0;
let peak = 0;
type Route = (call: Call, req: Request) => Response | Promise<Response>;
let route: Route = () => new Response("[]", { status: 404 });
const realFetch = globalThis.fetch;
const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  calls = [];
  inFlight = 0;
  peak = 0;
  route = () => json([], 404);
  globalThis.fetch = (async (input: Request) => {
    const url = new URL(input.url);
    const call: Call = {
      method: input.method,
      path: url.pathname,
      auth: input.headers.get("authorization"),
      sent: Date.now(),
    };
    calls.push(call);
    inFlight++;
    peak = Math.max(peak, inFlight);
    input.signal?.addEventListener("abort", () => (call.aborted = true));
    try {
      const res = await route(call, input);
      call.status = res.status;
      return res;
    } finally {
      inFlight--;
      call.done = Date.now();
    }
  }) as typeof fetch;
  (await import("../src/browser/visibility")).resetVisibility();
});
afterEach(async () => {
  (await import("@testing-library/react")).cleanup();
  (await import("../src/browser/visibility")).resetVisibility();
  globalThis.fetch = realFetch;
});
const proofs = (kind: "post" | "job" = "job") =>
  calls.filter(
    (c) =>
      c.path.endsWith("/comments") &&
      c.path.includes(kind === "post" ? "/posts/" : "/jobPostings/"),
  );

type Proven = import("../src/features/visibility").Proven;
/** The rows a list renders (falls back to every proven row where `visible` does not exist). */
const shownOf = (proven: Proven, ids: string[]) =>
  (proven as Partial<Proven>).visible ?? ids.filter((id) => proven.has(id));

/** A guest tree with the router context Links need. */
async function guestTree() {
  const [access, entities, router] = await Promise.all([
    import("../src/features/access"),
    import("../src/features/entities"),
    import("next/dist/shared/lib/app-router-context.shared-runtime"),
  ]);
  const stub = {
    back() {},
    forward() {},
    refresh() {},
    push() {},
    replace() {},
    prefetch() {},
  };
  const load = async () => ({
    watchAccess: ((publish: (state: unknown) => void) => {
      queueMicrotask(() => publish({ kind: "guest" }));
      return { dispose() {} };
    }) as never,
  });
  return function Tree({ children }: { children: React.ReactNode }) {
    return (
      <router.AppRouterContext.Provider value={stub as never}>
        <access.AccessProvider load={load}>
          <entities.EntityScope>{children}</entities.EntityScope>
        </access.AccessProvider>
      </router.AppRouterContext.Provider>
    );
  };
}

// ---------------------------------------------------------------------------------------------
// L2: the browser proof is validated like the server render (U/job, U/discussion).

test("L2: a proof is affirmative only for a thread whose every row and reply names the item", async () => {
  const v = await import("../src/browser/visibility");
  const comment = (parent: Record<string, string>, extra: object = {}) => ({
    id: row,
    content: "Test a finish on the underside first.",
    ...parent,
    ...extra,
  });
  for (const kind of ["job", "post"] as const) {
    const id = kind === "job" ? job : post;
    const field = kind === "job" ? "jobPostingId" : "postId";
    const mine = { [field]: id };
    const elsewhere = { [field]: other };
    const cases: [unknown, string, string][] = [
      [[], "visible", "empty thread"],
      [
        [comment(mine, { replies: [{ ...comment(mine), id: reply }] })],
        "visible",
        "rows and nested replies of this item",
      ],
      // judge surfaces.log:15-17: this array admitted a /jobs card while the cold document
      // returned 502.
      [[comment(elsewhere)], "unknown", "wrong-parent array"],
      [
        [comment(mine, { replies: [{ ...comment(elsewhere), id: reply }] })],
        "unknown",
        "wrong-parent nested reply",
      ],
      [[comment(mine, { replies: "none" })], "unknown", "replies not a list"],
      [[comment(mine, { replies: [5] })], "unknown", "malformed nested row"],
      [[{ id: row, ...mine }], "unknown", "row without text"],
      [[5], "unknown", "row not an object"],
      [{}, "unknown", "not a list"],
    ];
    for (const [body, verdict, label] of cases) {
      route = (call) =>
        call.path === proofPath(kind, id) ? json(body) : json([], 404);
      assert.equal(
        await v.readVisibility(kind, id, api),
        verdict,
        `${kind}: ${label}`,
      );
    }
  }
  assert.ok(
    calls.every((c) => c.auth === null),
    "proofs are anonymous",
  );
});

// ---------------------------------------------------------------------------------------------
// L2: a newer definitive public denial overrides the server-proven body, title and cards.

for (const kind of ["job", "post"] as const) {
  test(`L2: a guest thread denial on a hydrated ${kind} document withholds body, title and cards; a transient failure does not; checking again recovers`, async () => {
    const { act, fireEvent, render, screen, waitFor } =
      await import("@testing-library/react");
    const Tree = await guestTree();
    const { ProofGate } = await import("../src/features/visibility");
    const { CommentScope } = await import("../src/features/comments");
    const { Unavailable } = await import("../src/features/posts/post-actions");
    // Loaded lazily (and optional) so the regression fails on the document, not on the import.
    const OpenWork = await import("../src/features/showcase").then(
      (m) => m.OpenWork,
      () => () => null,
    );
    const id = kind === "job" ? job : post;
    const title = `Secret ${kind} title`;
    let thread = 403;
    route = (call) => {
      if (call.path === proofPath(kind, id))
        return thread === 200
          ? json([])
          : json({}, thread, { "Retry-After": "0" });
      if (
        call.path === "/api/jobpostings/" + job ||
        call.path === "/api/posts/" + post
      )
        return json({
          id,
          title,
          content: "x",
          upvotes: 0,
          downvotes: 0,
          comments: 0,
          budget: 1,
          area: "Maadi",
        });
      return json([], 404);
    };
    // The judge's split fixture: the server proof answered 200 (this is that render's first
    // mount), the browser's anonymous thread read answers 403.
    const doc = (token: string) => (
      <Tree>
        <ProofGate kind={kind} id={id} token={token} self={`/${kind}/${id}`}>
          <title>{`${title} · ExpertBridge`}</title>
          <CommentScope
            parent={{ kind, id }}
            self={`/${kind}/${id}`}
            served={[]}
          >
            <Unavailable kind={kind} id={id} noun={kind}>
              <h1>{title}</h1>
            </Unavailable>
          </CommentScope>
        </ProofGate>
        {kind === "job" && (
          <OpenWork
            jobs={{
              token: token + "-aside",
              rows: [
                { id, title: "Card " + title, area: "Maadi", budget: "$12.50" },
              ],
            }}
          />
        )}
      </Tree>
    );
    const leaked = () =>
      document.documentElement.outerHTML.includes(`Secret ${kind}`);
    render(doc("hydrated-" + kind));
    await screen.findByText(`This ${kind} is restricted.`);
    await waitFor(() =>
      assert.equal(
        document.title,
        `${kind === "job" ? "Job" : "Post"} unavailable · ExpertBridge`,
      ),
    );
    assert.ok(!leaked(), "denied: body, title or card still on screen");
    // Recovery: the item is public again and this viewer checks again.
    thread = 200;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    });
    await screen.findByRole("heading", { name: title });
    assert.equal(document.title, `${title} · ExpertBridge`);
    if (kind === "job") await screen.findByText("Card " + title);
    (await import("@testing-library/react")).cleanup();
    // A transient failure of the thread read is not a denial: the server's proof stands.
    thread = 503;
    render(doc("transient-" + kind));
    await screen.findByRole("heading", { name: title });
    await act(async () => sleep(50));
    // (Booleans, never DOM nodes, in assertions: printing a JSDOM node exhausts memory.)
    assert.equal(!!screen.queryByText(`This ${kind} is restricted.`), false);
    assert.equal(document.title, `${title} · ExpertBridge`);
    if (kind === "job") screen.getByText("Card " + title);
  });
}

/**
 * Records every DOM state in which `text` is still on the page, by where it is: body text, the
 * document title or a meta tag. States are sampled after every React commit (`commit`, for a
 * Profiler's onRender, which runs once the commit's DOM changes are applied) and after every
 * mutation batch, so a state that lasts a single commit is seen even when the next commit
 * follows within the same task.
 */
function watchFor(text: string) {
  const states: string[] = [];
  const check = () => {
    const where: string[] = [];
    if (document.body.textContent?.includes(text)) where.push("body");
    if (document.title.includes(text)) where.push("title");
    for (const meta of document.querySelectorAll("meta"))
      if (meta.getAttribute("content")?.includes(text)) where.push("meta");
    if (where.length)
      states.push(
        where.join("+") +
          (/is restricted\.|no longer exists\./.test(
            document.body.textContent ?? "",
          )
            ? " beside the denial"
            : ""),
      );
  };
  const observer = new window.MutationObserver(check);
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  return {
    states,
    commit: check,
    stop: () => {
      check();
      observer.disconnect();
    },
  };
}

// #413 (CI run 50904085006, attempt 2): a definitive answer newer than the server's proof
// replaced only the thread section first (post-actions Unavailable), so for at least one
// committed frame "This job is restricted." stood inside the document while its heading,
// title and description were still on the page (for this viewer's own 404/403 of the item, for
// good). The gate must replace the whole document in the first commit that shows the denial.
for (const kind of ["job", "post"] as const) {
  for (const [source, status] of [
    ["thread", 403],
    ["thread", 404],
    ["item", 403],
    ["item", 404],
  ] as const) {
    test(`L2: a ${status} ${source} read replaces the whole hydrated ${kind} document at once, never inside it`, async () => {
      const { render, screen, waitFor } =
        await import("@testing-library/react");
      const Tree = await guestTree();
      const { ProofGate } = await import("../src/features/visibility");
      const { CommentScope } = await import("../src/features/comments");
      const { Unavailable } =
        await import("../src/features/posts/post-actions");
      const id = kind === "job" ? job : post;
      const title = `Secret ${kind} title`;
      // Either the thread (the public-visibility read) or this viewer's read of the item itself
      // answers 403 or 404; the other read succeeds.
      const item = {
        id,
        title,
        content: "x",
        upvotes: 0,
        downvotes: 0,
        comments: 0,
        budget: 1,
        area: "Maadi",
      };
      route = (call) => {
        if (call.path === proofPath(kind, id))
          return source === "thread" ? json({}, status) : json([]);
        if (
          call.path === `/api/${kind === "job" ? "jobpostings" : "posts"}/${id}`
        )
          return source === "item" ? json({}, status) : json(item);
        return json([], 404);
      };
      const watch = watchFor("Secret");
      render(
        <React.Profiler id="document" onRender={watch.commit}>
          <Tree>
            <ProofGate
              kind={kind}
              id={id}
              token={`whole-${kind}-${source}-${status}`}
              self={`/${kind}/${id}`}
            >
              <title>{`${title} · ExpertBridge`}</title>
              <meta name="description" content={`Secret ${kind} description`} />
              <CommentScope
                parent={{ kind, id }}
                self={`/${kind}/${id}`}
                served={[]}
              >
                <Unavailable kind={kind} id={id} noun={kind}>
                  <h1>{title}</h1>
                </Unavailable>
              </CommentScope>
            </ProofGate>
          </Tree>
        </React.Profiler>,
      );
      await screen.findByText(
        status === 403
          ? `This ${kind} is restricted.`
          : `This ${kind} no longer exists.`,
      );
      await waitFor(() =>
        assert.ok(!document.documentElement.outerHTML.includes("Secret")),
      );
      watch.stop();
      assert.deepEqual(
        watch.states.filter((s) => s.endsWith("beside the denial")),
        [],
        "the denial rendered inside the still-visible document",
      );
      // Exactly one denial view: the gate's, never a nested one.
      assert.equal(document.querySelectorAll("#gone-title").length, 0);
      assert.equal(document.querySelectorAll("#proof-title").length, 1);
    });
  }
}

// ---------------------------------------------------------------------------------------------
// L1: every result attempt and every restoration needs a fresh proof; no stale flash.

test("L1: a new result attempt (query, filter, resubmission, retry) never reuses an earlier answer", async () => {
  const { act, render, screen } = await import("@testing-library/react");
  const Tree = await guestTree();
  const { useProven } = await import("../src/features/visibility");
  const v = await import("../src/browser/visibility");
  function Results({ since, ids }: { since: number; ids: string[] }) {
    const proven = useProven("job", ids, { since });
    return (
      <div>
        {shownOf(proven, ids).map((id) => (
          <article key={id}>Result {id}</article>
        ))}
        <p>{proven.pending ? "checking" : "settled"}</p>
      </div>
    );
  }
  let answer: Promise<Response> | Response = json([]);
  route = (call) =>
    call.path === proofPath("job", job) ? answer : json([], 404);
  // oak: allowed.
  const view = render(
    <Tree>
      <Results since={v.visibilityMark()} ids={[job]} />
    </Tree>,
  );
  await screen.findByText(`Result ${job}`);
  assert.equal(proofs().length, 1);
  // pine returns the same id; the job was revoked meanwhile. The answer is held: nothing shows.
  const held = deferred<Response>();
  answer = held.promise;
  const pine = v.visibilityMark();
  view.rerender(
    <Tree>
      <Results since={pine} ids={[job]} />
    </Tree>,
  );
  for (let i = 0; i < 5; i++) {
    assert.equal(!!screen.queryByText(`Result ${job}`), false, "stale flash");
    await act(async () => sleep(10));
  }
  await act(async () => {
    held.resolve(json({}, 403));
    await held.promise;
  });
  await screen.findByText("settled");
  assert.equal(!!screen.queryByText(`Result ${job}`), false);
  assert.equal(proofs().length, 2);
  // The same attempt re-rendering does not ask again (one proof per item per attempt).
  view.rerender(
    <Tree>
      <Results since={pine} ids={[job, job]} />
    </Tree>,
  );
  await act(async () => sleep(20));
  assert.equal(proofs().length, 2);
  // Resubmitting (or a filter or retry) is a new attempt: a new proof, still denied.
  view.rerender(
    <Tree>
      <Results since={v.visibilityMark()} ids={[job]} />
    </Tree>,
  );
  await act(async () => sleep(20));
  await screen.findByText("settled");
  assert.equal(proofs().length, 3);
  assert.equal(!!screen.queryByText(`Result ${job}`), false);
  // Public again: the next attempt shows it after its own proof.
  answer = json([]);
  view.rerender(
    <Tree>
      <Results since={v.visibilityMark()} ids={[job]} />
    </Tree>,
  );
  await screen.findByText(`Result ${job}`);
  assert.equal(proofs().length, 4);
});

test("L1: a restored showcase (/ and /home after Back) proves each row again before it shows", async () => {
  const { act, render, screen, cleanup } =
    await import("@testing-library/react");
  const Tree = await guestTree();
  const { OpenWork, FeaturedPost } = await import("../src/features/showcase");
  const jobs = {
    token: "showcase-jobs",
    rows: [
      {
        id: job,
        title: "Revocable walnut cabinet",
        area: "Maadi",
        budget: "$12.50",
      },
      { id: other, title: "Kept oak shelf", area: "Zamalek", budget: "$90.00" },
    ],
  };
  const featured = {
    token: "showcase-post",
    rows: [
      {
        id: post,
        title: "Revocable question",
        excerpt: "x",
        by: "Nour",
        initials: "N",
        tags: [],
        votes: 1,
        replies: 0,
      },
    ],
  };
  const page = () => (
    <Tree>
      <FeaturedPost post={featured} />
      <OpenWork jobs={jobs} aside />
    </Tree>
  );
  // First mount: what the server just proved, with no browser read.
  render(page());
  await screen.findByText("Revocable walnut cabinet");
  screen.getByText("Revocable question");
  screen.getByText("Maadi · $12.50");
  assert.equal(proofs("job").length + proofs("post").length, 0);
  cleanup();
  // Back after revocation: held answers show nothing (no stale flash), denials stay hidden.
  const held = deferred<void>();
  route = async (call) => {
    await held.promise;
    if (call.path === proofPath("job", other)) return json([]);
    return json({}, 403);
  };
  render(page());
  for (let i = 0; i < 5; i++) {
    assert.ok(
      !/Revocable|Kept oak/.test(document.body.innerHTML),
      "restored showcase shown before its proof",
    );
    await act(async () => sleep(10));
  }
  assert.equal(proofs("job").length, 2);
  assert.equal(proofs("post").length, 1);
  await act(async () => {
    held.resolve();
    await held.promise;
  });
  await screen.findByText("Kept oak shelf");
  assert.ok(!/Revocable/.test(document.body.innerHTML));
  cleanup();
  // Allowed again: the next restoration shows every row after its own check.
  route = () => json([]);
  render(page());
  await screen.findByText("Revocable walnut cabinet");
  await screen.findByText("Revocable question");
  assert.equal(proofs("job").length, 4);
  assert.equal(proofs("post").length, 2);
});

// ---------------------------------------------------------------------------------------------
// §4: check only what is shown plus a short lookahead, in order, visible work first.

function List({
  ids,
  priority = 0,
  label = "Row",
  pageSize,
}: {
  ids: string[];
  priority?: number;
  label?: string;
  pageSize?: number;
}) {
  const { useProven, ProofNotice, proofPage } = visibility!;
  const [show, setShow] = React.useState(pageSize ?? proofPage);
  const proven = useProven("job", ids, { show, priority });
  return (
    <section aria-label={label}>
      {shownOf(proven, ids).map((id) => (
        <article key={id}>
          {label} {ids.indexOf(id)}
        </article>
      ))}
      {(proven as Partial<Proven>).more && (
        <button
          type="button"
          onClick={() => setShow(show + (pageSize ?? proofPage))}
        >
          Show more {label}
        </button>
      )}
      <p>{proven.pending ? `${label} checking` : `${label} settled`}</p>
      <ProofNotice proven={proven} one="row" many="rows" />
    </section>
  );
}
let visibility: typeof import("../src/features/visibility") | null = null;

test("§4: a 100-row list checks the shown page plus a short lookahead, and shows rows in order", async () => {
  visibility = await import("../src/features/visibility");
  const { act, render, screen } = await import("@testing-library/react");
  const Tree = await guestTree();
  const ids = many(100);
  const gates = new Map(ids.map((id) => [id, deferred<void>()]));
  route = async (call) => {
    const id = call.path.split("/")[3];
    await gates.get(id)?.promise;
    return json([]);
  };
  render(
    <Tree>
      <List ids={ids} />
    </Tree>,
  );
  await act(async () => sleep(30));
  // Four at a time, the first rows first.
  assert.deepEqual(
    proofs().map((c) => c.path),
    ids.slice(0, 4).map((id) => proofPath("job", id)),
  );
  // Row 1 answers before row 0: nothing is inserted above an unanswered row.
  await act(async () => {
    gates.get(ids[1])!.resolve();
    await sleep(20);
  });
  assert.equal(screen.queryAllByRole("article").length, 0);
  await act(async () => {
    for (const id of ids.slice(0, 20)) gates.get(id)!.resolve();
    await sleep(50);
  });
  await screen.findByText("Row settled");
  assert.equal(screen.getAllByRole("article").length, 10);
  // judge budget.log: 100 browser checks for 100 results. Here: 10 shown + 5 lookahead.
  assert.equal(proofs().length, 15);
  assert.deepEqual(
    proofs().map((c) => c.path),
    ids.slice(0, 15).map((id) => proofPath("job", id)),
  );
  assert.ok(peak <= 4, "at most four checks at once");
  // Show more reveals the lookahead at once and checks the next lookahead only.
  await act(async () => {
    screen.getByRole("button", { name: "Show more Row" }).click();
    for (const gate of gates.values()) gate.resolve();
    await sleep(80);
  });
  await screen.findByText("Row 19");
  assert.deepEqual(
    proofs().map((c) => c.path),
    ids.slice(0, 25).map((id) => proofPath("job", id)),
  );
  assert.deepEqual(
    screen.getAllByRole("article").map((a) => a.textContent),
    ids.slice(0, 20).map((_, i) => `Row ${i}`),
  );
});

test("§4: the main list is checked before side panels; a released attempt cancels what only it needed", async () => {
  visibility = await import("../src/features/visibility");
  const v = await import("../src/browser/visibility");
  const { act, render } = await import("@testing-library/react");
  const Tree = await guestTree();
  const blockers = many(4).map((id) => id.replace(/^8/, "9"));
  const main = many(3);
  const aside = many(6).slice(3);
  const gates = new Map<string, ReturnType<typeof deferred<void>>>();
  route = async (call) => {
    const id = call.path.split("/")[3];
    if (!gates.has(id)) gates.set(id, deferred<void>());
    await gates.get(id)!.promise;
    return json([]);
  };
  // Four slow checks fill every slot.
  const mark = v.visibilityMark();
  for (const id of blockers)
    void v.proveVisible("job", id, api, { since: mark });
  await act(async () => sleep(20));
  render(
    <Tree>
      <List ids={aside} priority={visibility.asidePriority} label="Aside" />
      <List ids={main} label="Main" />
    </Tree>,
  );
  await act(async () => sleep(20));
  assert.equal(proofs().length, 4, "nothing jumps the full queue");
  await act(async () => {
    for (const id of blockers) gates.get(id)!.resolve();
    await sleep(30);
  });
  assert.deepEqual(
    proofs()
      .slice(4, 8)
      .map((c) => c.path.split("/")[3]),
    [...main, aside[0]],
    "the main list goes first",
  );
  // Cancellation: an owner's queued checks never go out; its running ones are aborted; a check
  // another surface also wants keeps going.
  const a = {};
  const b = {};
  const ids = many(12).slice(6);
  const m2 = v.visibilityMark();
  const results = ids.map((id, i) =>
    v.proveVisible("job", id, api, { since: m2, owner: i === 0 ? b : a }),
  );
  void v.proveVisible("job", ids[1], api, { since: m2, owner: b });
  await act(async () => sleep(20));
  const before = proofs().length;
  v.releaseProofs(a);
  await act(async () => {
    for (const g of gates.values()) g.resolve();
    for (const id of ids) {
      if (!gates.has(id)) gates.set(id, deferred<void>());
      gates.get(id)!.resolve();
    }
    await sleep(50);
  });
  const settled = await Promise.all(results);
  assert.equal(settled[0], "visible", "b's own check");
  assert.equal(settled[1], "visible", "shared with b");
  assert.ok(
    settled.slice(2).every((s) => s === null),
    "a's checks cancelled",
  );
  const sent = proofs()
    .slice(before)
    .map((c) => c.path.split("/")[3]);
  assert.ok(
    ids.slice(2).every((id) => !sent.includes(id)),
    "a queued check of a released attempt was sent",
  );
  assert.ok(
    proofs()
      .filter((c) => ids.slice(2).includes(c.path.split("/")[3]))
      .every((c) => c.aborted),
    "a running check of a released attempt was not aborted",
  );
});

test("§4: a throttled answer pauses every check for Retry-After; rows stay hidden and retryable", async () => {
  visibility = await import("../src/features/visibility");
  const v = await import("../src/browser/visibility");
  const { act, fireEvent, render, screen } =
    await import("@testing-library/react");
  const Tree = await guestTree();
  const ids = many(6);
  let throttled = 1;
  route = (call) => {
    if (call.path === proofPath("job", ids[0]) && throttled-- > 0)
      return json({}, 429, { "Retry-After": "1" });
    return json([]);
  };
  render(
    <Tree>
      <List ids={ids} pageSize={6} />
    </Tree>,
  );
  await screen.findByText(/1 row could not be confirmed/);
  const limited = proofs().find((c) => c.status === 429)!;
  // The row stays hidden while the queue waits, and is offered for retry.
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await act(async () => sleep(400));
  const during = proofs().filter(
    (c) => c.sent > limited.done! && c.sent < limited.done! + 950,
  );
  assert.deepEqual(during, [], "a check was sent before Retry-After passed");
  assert.equal(!!screen.queryByText("Row 0"), false);
  assert.ok(v.proofPause() > Date.now(), "the queue is paused");
  screen.getByText(/asked us to slow down/);
  await screen.findByText("Row 0", undefined, { timeout: 3000 });
  assert.deepEqual(
    screen.getAllByRole("article").map((a) => a.textContent),
    ids.map((_, i) => `Row ${i}`),
  );
  // Unreadable Retry-After (the API sends 60, which the browser may not see): 60 s.
  v.resetVisibility();
  route = () => json({}, 429);
  const started = Date.now();
  assert.equal(
    await v.proveVisible("job", other, api, { since: v.visibilityMark() }),
    "unknown",
  );
  assert.ok(v.proofPause() >= started + 59_000, "default throttle wait");
});

test("§4 (judge budget.log): 100 results, 30 checks per window then 429 — progressive reveal to 100", async () => {
  visibility = await import("../src/features/visibility");
  const { act, fireEvent, render, screen } =
    await import("@testing-library/react");
  const Tree = await guestTree();
  const ids = many(100);
  // The API's anonymous budget, scaled down in time: 30 requests per window, then 429 with the
  // time left in the window as Retry-After.
  const windowMs = 1000;
  let windowStart = 0;
  let used = 0;
  const limited: number[] = [];
  route = async () => {
    const now = Date.now();
    if (now - windowStart >= windowMs) {
      windowStart = now;
      used = 0;
    }
    await sleep(5);
    if (++used > 30) {
      limited.push(Date.now());
      return json({}, 429, {
        "Retry-After": String(Math.ceil((windowStart + windowMs - now) / 1000)),
      });
    }
    return json([]);
  };
  render(
    <Tree>
      <List ids={ids} />
    </Tree>,
  );
  await screen.findByText("Row settled");
  // Only the first viewport and a short lookahead are checked at first.
  assert.equal(proofs().length, 15);
  assert.equal(screen.getAllByRole("article").length, 10);
  for (
    let i = 0;
    i < 200 && screen.queryAllByRole("article").length < 100;
    i++
  ) {
    const more = screen.queryByRole("button", { name: "Show more Row" });
    if (more) fireEvent.click(more);
    const retry = screen.queryByRole("button", { name: "Try again" });
    if (retry && !retry.getAttribute("aria-busy")) fireEvent.click(retry);
    await act(async () => sleep(60));
  }
  assert.deepEqual(
    screen.getAllByRole("article").map((a) => a.textContent),
    ids.map((_, i) => `Row ${i}`),
    "all 100 rows, in order",
  );
  assert.equal(!!screen.queryByText(/could not be confirmed/), false);
  assert.ok(peak <= 4, "at most four checks at once");
  // Every row was checked once, plus once more for each throttled answer.
  assert.equal(proofs().length, 100 + limited.length);
  // Nothing was sent while a Retry-After was pending.
  for (const at of limited) {
    const early = proofs().filter((c) => c.sent > at + 5 && c.sent < at + 900);
    assert.deepEqual(
      early.map((c) => c.sent - at),
      [],
      "sent during Retry-After",
    );
  }
});

test("§4: the jobs feed never claims every open job while a check failed", async () => {
  const { fireEvent, render, screen } = await import("@testing-library/react");
  const Tree = await guestTree();
  const { JobsFeed } = await import("../src/features/jobs/jobs-feed");
  const dto = (id: string, title: string) => ({
    id,
    title,
    content: "Two oak units.",
    author: { id: other, firstName: "Amr", lastName: "Salem" },
    budget: 12.5,
    area: "Maadi",
    upvotes: 0,
    downvotes: 0,
    comments: 0,
  });
  let second = 503;
  route = (call) => {
    if (call.path === "/api/jobpostings/feed")
      return json({
        jobPostings: [dto(job, "Oak shelves"), dto(other, "Walnut desk")],
        pageInfo: { hasNextPage: false },
      });
    if (call.path === proofPath("job", other))
      return second === 200
        ? json([])
        : json({}, second, { "Retry-After": "0" });
    if (call.path.endsWith("/comments")) return json([]);
    return json([], 404);
  };
  render(
    <Tree>
      <JobsFeed />
    </Tree>,
  );
  await screen.findByText(
    "1 job could not be confirmed as public, so it is hidden.",
  );
  screen.getByText("Oak shelves");
  screen.getByText("$12.50");
  assert.equal(!!screen.queryByText("You’ve seen every open job."), false);
  assert.equal(!!screen.queryByText("Walnut desk"), false);
  second = 200;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Walnut desk");
  await screen.findByText("You’ve seen every open job.");
});

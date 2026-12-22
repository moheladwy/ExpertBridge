// #413 K1, K7, J16: the post, job and comment editors. Late bodies and imports never cross an
// account; drafts are versioned, expire, are honest about where they went, ask before being
// discarded and survive a lock or an account switch for their own owner only.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import * as React from "react";
import { JSDOM } from "jsdom";

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  { url: "http://localhost/posts/create" },
);
Object.assign(globalThis, {
  window,
  self: window,
  document: window.document,
  localStorage: window.localStorage,
});

const origin = "https://api.example.invalid";
const postId = "11111111-2222-4333-8444-555555555555";
const jobId = "424dc474-4537-4064-95d8-798dc2c80574";
const author = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
const content = "one two three four five six seven eight nine ten";

async function testing() {
  const { act, cleanup, fireEvent, render, screen, waitFor } =
    await import("@testing-library/react");
  return { act, cleanup, fireEvent, render, screen, waitFor };
}
beforeEach(() => {
  window.localStorage.clear();
});
afterEach(async () => (await testing()).cleanup());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function identity(uid: string) {
  return {
    uid,
    email: uid + "@example.invalid",
    emailVerified: true,
    displayName: null,
    getIdToken: async () => uid + "-token",
  };
}
/** A response whose headers arrive now and whose body arrives when the test says so. */
function lateBody() {
  const body = deferred<unknown>();
  const response = new Response(
    new ReadableStream({
      async start(controller) {
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify(await body.promise)),
        );
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
  return { response, release: body.resolve };
}

type Sent = { method: string; path: string; body: unknown };
/** Global fetch for the browser modules, the access harness and a router that records moves. */
async function harness(route: (req: Request) => Promise<Response> | Response) {
  const sent: Sent[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const body =
      req.method === "GET"
        ? null
        : await req
            .clone()
            .json()
            .catch(() => null);
    sent.push({ method: req.method, path: url.pathname, body });
    return route(req);
  }) as typeof fetch;
  const moves: string[] = [];
  const router = {
    push: (href: string) => moves.push("push " + href),
    replace: (href: string) => moves.push("replace " + href),
    refresh: () => moves.push("refresh"),
    prefetch: () => undefined,
    back: () => undefined,
    forward: () => undefined,
  };
  const { AppRouterContext } =
    await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { AccessProvider } = await import("../src/features/access");
  const { EntityScope, useEntityStore } =
    await import("../src/features/entities");
  const { SessionOwner } = await import("../src/browser/session");
  // The viewer cache is per tree (EntityScope, as in the root layout); the probe exposes the
  // store the tree currently offers, so a test can check the next viewer's cache.
  let offered: ReturnType<typeof useEntityStore> = null;
  function Probe() {
    offered = useEntityStore();
    return null;
  }
  const owner = new SessionOwner();
  let publish: ((state: unknown) => void) | undefined;
  const load = async () => ({
    watchAccess: ((next: (state: unknown) => void) => {
      publish = next;
      return { dispose() {} };
    }) as never,
  });
  function Shell({ children }: { children: React.ReactNode }) {
    return (
      <AppRouterContext.Provider value={router as never}>
        <AccessProvider load={load}>
          <EntityScope>
            <Probe />
            {children}
          </EntityScope>
        </AccessProvider>
      </AppRouterContext.Provider>
    );
  }
  const { act } = await testing();
  return {
    sent,
    moves,
    Shell,
    owner,
    /** The viewer cache the tree offers now (null while access is checked). */
    store: () => offered,
    /** Sign `uid` in as a new session generation (a fresh login or another account). */
    async signIn(uid: string) {
      for (let i = 0; !publish && i < 50; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      const session = owner.begin(identity(uid));
      await act(async () => publish!({ kind: "checking" }));
      await act(async () =>
        publish!({
          kind: "ready",
          session,
          profileId: author,
          origin,
          projects: {},
        }),
      );
      return session;
    },
  };
}
async function memberView<P>(
  render: (member: never, props: P) => React.ReactNode,
  props: P,
) {
  const { useAccess } = await import("../src/features/access");
  return function Host() {
    const access = useAccess();
    if (access.kind !== "ready") return <p>{access.kind}</p>;
    return <>{render(access as never, props)}</>;
  };
}
const postJson = (title: string) => ({
  id: postId,
  title,
  content: "Replace cracked board",
  author: { id: author, firstName: "Alice" },
  upvotes: 1,
  downvotes: 0,
  isUpvoted: true,
});

for (const next of ["b", "a"]) {
  test(`a post edit whose body arrives after ${next === "a" ? "a fresh same-UID login" : "A→B"} changes no cache, route or draft (K1)`, async () => {
    const { fireEvent, render, screen, act } = await testing();
    const { PostForm } = await import("../src/features/posts/post-form");
    const late = lateBody();
    const h = await harness(() => late.response);
    const Host = await memberView(
      (member, p: { initial: { title: string; content: string } }) => (
        <PostForm member={member} postId={postId} initial={p.initial} />
      ),
      { initial: { title: "Oak repair", content: "Replace cracked board" } },
    );
    render(
      <h.Shell>
        <Host />
      </h.Shell>,
    );
    await h.signIn("a");
    fireEvent.change(screen.getByLabelText("Question title"), {
      target: { value: "Oak repair, part two" },
    });
    // Whatever the key format, A's edit is drafted on this device.
    const drafts = () =>
      Object.keys(window.localStorage).filter((k) => k.includes(postId));
    const kept = drafts();
    assert.equal(kept.length, 1, "A's edit is drafted");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    for (let i = 0; i < 50 && !h.sent.length; i++) await tick();
    assert.equal(h.sent.at(-1)?.method, "PATCH");
    await h.signIn(next);
    const bStore = h.store();
    assert.ok(bStore, "the next viewer has a cache");
    await act(async () => {
      late.release(postJson("old post"));
      for (let i = 0; i < 20; i++) await tick();
    });
    assert.equal(bStore.get("post", postId), undefined, "no stale cache write");
    assert.deepEqual(h.moves, [], "no navigation for the next viewer");
    assert.deepEqual(drafts(), kept, "A's draft is not cleaned up");
    assert.equal(Boolean(screen.queryByText(/old post/)), false);
  });
}

test("a new question whose import or body settles after A→B sends, resets and moves nothing (K1)", async () => {
  const { fireEvent, render, screen, act, cleanup } = await testing();
  const { PostForm } = await import("../src/features/posts/post-form");
  for (const phase of ["import", "body"] as const) {
    const late = lateBody();
    const h = await harness(() => late.response);
    const Host = await memberView((member) => <PostForm member={member} />, {});
    render(
      <h.Shell>
        <Host />
      </h.Shell>,
    );
    await h.signIn("a");
    fireEvent.change(screen.getByLabelText("Question title"), {
      target: { value: "How do I oil oak shelves?" },
    });
    fireEvent.change(screen.getByLabelText("Details"), {
      target: { value: content },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish question" }));
    // "import": B arrives while the module is still loading; "body": after the POST.
    if (phase === "body")
      for (let i = 0; i < 50 && !h.sent.length; i++) await tick();
    await h.signIn("b");
    const bStore = h.store();
    assert.ok(bStore, "the next viewer has a cache");
    const feed = bStore.getState().feeds.post;
    await act(async () => {
      late.release(postJson("A's question"));
      for (let i = 0; i < 20; i++) await tick();
    });
    assert.equal(
      h.sent.filter((s) => s.method === "POST").length,
      phase === "body" ? 1 : 0,
      phase,
    );
    assert.equal(bStore.getState().feeds.post, feed, "B's feed is not reset");
    assert.deepEqual(h.moves, [], phase);
    cleanup();
  }
});

const job = (area: string) => ({
  id: jobId,
  title: "Build oak bookshelves",
  content,
  author: { id: author, firstName: "Nour" },
  budget: 850,
  area,
});
const area450 = (
  "Villa 12, Road 9, Maadi, Cairo, Egypt. " + "x".repeat(450)
).slice(0, 450);

async function editJob(
  route: (req: Request) => Promise<Response> | Response,
  seed?: () => void,
) {
  const { render, screen } = await testing();
  const { EditJob } = await import("../src/features/jobs/job-form");
  const h = await harness(route);
  seed?.();
  render(
    <h.Shell>
      <EditJob id={jobId} />
    </h.Shell>,
  );
  const session = await h.signIn("a");
  await screen.findByLabelText("Budget (USD)");
  return { h, session };
}

test("a job edit whose body arrives after A→B resets no list and goes nowhere (K1)", async () => {
  const { fireEvent, screen, act } = await testing();
  const late = lateBody();
  const { h } = await editJob((req) =>
    req.method === "GET" ? Response.json(job(area450)) : late.response,
  );
  fireEvent.change(screen.getByLabelText("Budget (USD)"), {
    target: { value: "900" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  for (let i = 0; i < 50 && !h.sent.some((s) => s.method === "PATCH"); i++)
    await tick();
  await h.signIn("b");
  const bStore = h.store();
  assert.ok(bStore, "the next viewer has a cache");
  bStore.put(
    "job",
    (await import("../src/contracts/job")).projectJobPosting(job("B's own")),
  );
  await act(async () => {
    late.release(job(area450));
    for (let i = 0; i < 20; i++) await tick();
  });
  assert.equal(bStore.get("job", jobId)?.areaValue, "B's own", "B's list kept");
  assert.deepEqual(h.moves, []);
});

test("a legacy unversioned job draft never shortens a saved 450-character area (K7)", async () => {
  const { fireEvent, screen, act } = await testing();
  const { draftKey } = await import("../src/browser/drafts");
  const legacy = `eb.draft.job-edit.a.${jobId}`;
  const { h } = await editJob(
    () => Response.json(job(area450)),
    () => {
      window.localStorage.setItem(
        legacy,
        JSON.stringify({
          title: "Build oak bookshelves",
          budget: "850",
          area: area450.slice(0, 120),
          content,
        }),
      );
    },
  );
  const field = screen.getByLabelText("Location") as HTMLInputElement;
  assert.equal(field.value, area450, "the exact saved location is edited");
  assert.equal(window.localStorage.getItem(legacy), null, "quarantined");
  fireEvent.change(screen.getByLabelText("Budget (USD)"), {
    target: { value: "900" },
  });
  // The new draft is versioned and remembers the saved values it started from.
  const saved = JSON.parse(
    window.localStorage.getItem(draftKey("a", "job-edit:" + jobId))!,
  );
  assert.equal(saved.v, 1);
  assert.equal(saved.value.base.area, area450);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    for (let i = 0; i < 20; i++) await tick();
  });
  const patch = h.sent.find((s) => s.method === "PATCH");
  assert.deepEqual(patch?.body, { budget: 900 }, "area is omitted");
  assert.deepEqual(h.moves, ["push /job/" + jobId]);
  assert.equal(
    window.localStorage.getItem(draftKey("a", "job-edit:" + jobId)),
    null,
    "cleaned up after a successful save",
  );
});

test("an edit draft restores only the owner's changes over newer saved values (K7, J16)", async () => {
  const { screen } = await testing();
  const { draftKey } = await import("../src/browser/drafts");
  const base = {
    title: "Build oak bookshelves",
    budget: "850",
    area: area450.slice(0, 120),
    content,
  };
  await editJob(
    () => Response.json(job(area450)),
    () => {
      window.localStorage.setItem(
        draftKey("a", "job-edit:" + jobId),
        JSON.stringify({
          v: 1,
          at: Date.now(),
          value: { base, form: { ...base, budget: "900" } },
        }),
      );
    },
  );
  assert.equal(
    (screen.getByLabelText("Location") as HTMLInputElement).value,
    area450,
    "the untouched location is the saved one, not the draft's",
  );
  assert.equal(
    (screen.getByLabelText("Budget (USD)") as HTMLInputElement).value,
    "900",
  );
  screen.getByText("We restored your unsaved draft.", { exact: false });
});

test("drafts expire after 24 hours, other versions are ignored, fresh ones are restored (J16)", async () => {
  const { render, screen, cleanup } = await testing();
  const { PostForm } = await import("../src/features/posts/post-form");
  const { draftKey, draftTtl } = await import("../src/browser/drafts");
  const key = draftKey("a", "post-new");
  const value = { title: "Unsent oak question", content };
  for (const [record, restored] of [
    [{ v: 1, at: Date.now() - draftTtl - 1, value }, false],
    [{ v: 0, at: Date.now(), value }, false],
    [{ v: 1, at: Date.now() - 60_000, value }, true],
  ] as const) {
    window.localStorage.setItem(key, JSON.stringify(record));
    const h = await harness(() => Response.json({}));
    const Host = await memberView((member) => <PostForm member={member} />, {});
    render(
      <h.Shell>
        <Host />
      </h.Shell>,
    );
    await h.signIn("a");
    const title = screen.getByLabelText("Question title") as HTMLInputElement;
    assert.equal(
      title.value,
      restored ? value.title : "",
      JSON.stringify(record),
    );
    assert.equal(Boolean(screen.queryByText(/We restored/)), restored);
    if (!restored) assert.equal(window.localStorage.getItem(key), null);
    cleanup();
  }
});

test("unavailable storage is reported honestly, and a failed save never claims a saved draft (J16)", async () => {
  const { fireEvent, render, screen, act } = await testing();
  const { PostForm } = await import("../src/features/posts/post-form");
  const h = await harness(() => new Response(null, { status: 503 }));
  // A private mode or policy that refuses localStorage writes.
  const storage = window.localStorage;
  Object.assign(globalThis, {
    localStorage: {
      getItem: (key: string) => storage.getItem(key),
      removeItem: (key: string) => storage.removeItem(key),
      key: (index: number) => storage.key(index),
      get length() {
        return storage.length;
      },
      setItem: () => {
        throw new window.DOMException("Quota", "QuotaExceededError");
      },
    },
  });
  try {
    const Host = await memberView((member) => <PostForm member={member} />, {});
    render(
      <h.Shell>
        <Host />
      </h.Shell>,
    );
    await h.signIn("a");
    fireEvent.change(screen.getByLabelText("Question title"), {
      target: { value: "How do I oil oak shelves?" },
    });
    fireEvent.change(screen.getByLabelText("Details"), {
      target: { value: content },
    });
    screen.getByText(
      "This browser did not let us save a draft, so it is kept in this tab only.",
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Publish question" }));
      for (let i = 0; i < 40; i++) await tick();
    });
    const alert = screen.getByRole("alert").textContent ?? "";
    assert.match(alert, /We could not reach ExpertBridge/);
    assert.match(alert, /kept in this tab only/);
    assert.doesNotMatch(alert, /saved on this device/);
  } finally {
    Object.assign(globalThis, { localStorage: storage });
  }
});

test("cancelling dirty work asks first; keep editing or discard (J16)", async () => {
  const { fireEvent, render, screen } = await testing();
  const { PostForm } = await import("../src/features/posts/post-form");
  const { draftKey } = await import("../src/browser/drafts");
  const h = await harness(() => Response.json({}));
  const Host = await memberView(
    (member) => (
      <PostForm
        member={member}
        postId={postId}
        initial={{ title: "Oak repair", content: "Replace cracked board" }}
      />
    ),
    {},
  );
  render(
    <h.Shell>
      <Host />
    </h.Shell>,
  );
  await h.signIn("a");
  // Clean: Cancel is a plain link.
  assert.equal(
    screen.getByRole("link", { name: "Cancel" }).getAttribute("href"),
    "/posts/" + postId,
  );
  const title = () =>
    screen.getByLabelText("Question title") as HTMLInputElement;
  fireEvent.change(title(), { target: { value: "Oak repair, revised" } });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  assert.equal(
    window.document.activeElement?.textContent,
    "Keep editing",
    "the safe choice is focused",
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
  assert.equal(title().value, "Oak repair, revised");
  assert.deepEqual(h.moves, []);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
  assert.deepEqual(h.moves, ["push /posts/" + postId]);
  assert.equal(
    window.localStorage.getItem(draftKey("a", "post-edit:" + postId)),
    null,
  );
});

test("work survives a lock or BFCache for its owner and is never shown to another account (J16)", async () => {
  const { fireEvent, render, screen } = await testing();
  const { PostForm } = await import("../src/features/posts/post-form");
  const { CommentForm, questionCopy } =
    await import("../src/features/comments");
  const h = await harness(() => Response.json({}));
  const Host = await memberView(
    (member) => (
      <>
        <PostForm member={member} />
        <CommentForm
          parent={{ kind: "job", id: jobId }}
          self={"/jobs/" + jobId}
          copy={questionCopy}
        />
      </>
    ),
    {},
  );
  render(
    <h.Shell>
      <Host />
    </h.Shell>,
  );
  await h.signIn("a");
  const title = () =>
    screen.getByLabelText("Question title") as HTMLInputElement;
  const question = () =>
    screen.getByLabelText("Add a comment") as HTMLTextAreaElement;
  fireEvent.change(title(), { target: { value: "Alice's unsent question" } });
  fireEvent.change(question(), { target: { value: "Alice's unsent comment" } });
  // BFCache restore or a resumed lock: same owner, new generation, a remounted tree.
  await h.signIn("a");
  assert.equal(title().value, "Alice's unsent question");
  assert.equal(question().value, "Alice's unsent comment");
  // Another account: nothing of Alice.
  await h.signIn("b");
  assert.equal(title().value, "");
  assert.equal(question().value, "");
  // Alice returns: her question draft (kept on this device) comes back; the comment was
  // kept in memory only and is gone with the switch.
  await h.signIn("a");
  assert.equal(title().value, "Alice's unsent question");
  assert.equal(question().value, "");
});

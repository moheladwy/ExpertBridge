// J10, J13, K3: the viewer cache is owned by each React tree and session generation; partial
// failures stay retryable with cached data; successful writes are never reported as failures.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as React from "react";
import { JSDOM } from "jsdom";
import type { EntityStore } from "../src/browser/entity-store";

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  { url: "http://localhost/posts/x" },
);
Object.assign(globalThis, {
  window,
  self: window,
  document: window.document,
  location: window.location,
});
Object.assign(process.env, {
  NEXT_PUBLIC_API_URL: "https://api.example.invalid",
  NEXT_PUBLIC_MEDIA_ORIGIN: "https://storage.example.invalid",
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
});

async function testing() {
  return import("@testing-library/react");
}
afterEach(async () => (await testing()).cleanup());

const api = "https://api.example.invalid";
const postId = "424dc474-4537-4064-95d8-798dc2c80571";
const jobId = "424dc474-4537-4064-95d8-798dc2c80572";
const rootId = "424dc474-4537-4064-95d8-798dc2c80573";
const replyId = "424dc474-4537-4064-95d8-798dc2c80574";
const other = "8f5a6c1e-1b2c-4d3e-8f90-123456789a11";
const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789a10";

const session = (uid: string, generation: number) => {
  const controller = new AbortController();
  return {
    uid,
    key: JSON.stringify([uid, generation]),
    email: uid + "@example.invalid",
    emailVerified: true,
    displayName: null,
    signal: controller.signal,
    abort: () => controller.abort(),
    assertCurrent() {
      if (controller.signal.aborted) throw new Error("Session replaced");
    },
    token: async () => uid + "-token",
  };
};
const ready = (s: ReturnType<typeof session>, profileId = me) => ({
  kind: "ready",
  session: s,
  profileId,
  origin: api,
  projects: {},
});
type Publish = (state: unknown) => void;
function harness() {
  let publish: Publish | undefined;
  const load = async () => ({
    watchAccess: ((next: Publish) => {
      publish = next;
      return { dispose() {} };
    }) as never,
  });
  return {
    load,
    async publish(state: unknown) {
      for (let i = 0; !publish && i < 50; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(publish, "provider never subscribed");
      publish(state);
    },
  };
}

// API fixtures in the server's shapes.
const postDto = (extra: Record<string, unknown> = {}) => ({
  id: postId,
  title: "What finish brings out the grain in oak?",
  content: "Natural finish please.",
  author: { id: other, firstName: "Nour", lastName: "Test" },
  upvotes: 3,
  downvotes: 0,
  comments: 1,
  ...extra,
});
const jobDto = (extra: Record<string, unknown> = {}) => ({
  id: jobId,
  title: "Build oak bookshelves",
  content: "Two oak units.",
  author: { id: other, firstName: "Amr", lastName: "Salem" },
  budget: 850,
  area: "Maadi, Cairo",
  upvotes: 1,
  downvotes: 0,
  comments: 0,
  isAppliedFor: false,
  ...extra,
});
const commentDto = (id: string, content: string, authorId = other) => ({
  id,
  postId,
  authorId,
  author: { id: authorId, firstName: "Dina", lastName: "Writer" },
  content,
  createdAt: new Date(Date.now() - 3600_000).toISOString(),
  upvotes: 0,
  downvotes: 0,
  replies: [],
});

type Route = (method: string, path: string) => Response | Promise<Response>;
let route: Route = () => new Response(null, { status: 404 });
globalThis.fetch = (async (input: Request) => {
  const url = new URL(input.url);
  return route(input.method, url.pathname);
}) as typeof fetch;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function modules() {
  const [access, entities, router] = await Promise.all([
    import("../src/features/access"),
    import("../src/features/entities"),
    import("next/dist/shared/lib/app-router-context.shared-runtime"),
  ]);
  // Before the per-tree scope existed the hook used a module singleton; the tests then run
  // without it and must fail on the behaviour, not on a missing export.
  const Scope =
    (entities as { EntityScope?: React.FC<{ children: React.ReactNode }> })
      .EntityScope ?? React.Fragment;
  const stub = {
    back() {},
    forward() {},
    refresh() {},
    push() {},
    replace() {},
    prefetch() {},
  };
  function Tree({
    load,
    children,
  }: {
    load: () => Promise<never>;
    children: React.ReactNode;
  }) {
    return (
      <router.AppRouterContext.Provider value={stub as never}>
        <access.AccessProvider load={load}>
          <Scope>{children}</Scope>
        </access.AccessProvider>
      </router.AppRouterContext.Provider>
    );
  }
  const seen: Record<string, EntityStore | null> = {};
  function Probe({ name }: { name: string }) {
    const store = entities.useEntityStore();
    seen[name] = store;
    return (
      <p>
        {name}: {store ? "store" : "none"}
      </p>
    );
  }
  return { Tree, Probe, seen };
}
const feedPost = (upvotes = 3) => ({
  id: postId,
  title: "What finish brings out the grain in oak?",
  content: "Natural finish please.",
  author: {
    name: "Nour Test",
    initials: "NT",
    profileId: other,
    handle: null,
    jobTitle: "",
  },
  createdAt: null,
  editedAt: null,
  upvotes,
  downvotes: 0,
  replies: 1,
  vote: null,
  tags: [],
  media: [],
});
const feedJob = (upvotes = 1) => ({
  id: jobId,
  title: "Build oak bookshelves",
  content: "Two oak units.",
  author: {
    name: "Amr Salem",
    initials: "AS",
    profileId: other,
    handle: null,
    jobTitle: "",
  },
  createdAt: null,
  editedAt: null,
  budget: 850,
  area: "Maadi, Cairo",
  areaValue: "Maadi, Cairo",
  applied: false,
  vote: null,
  media: [],
  upvotes,
  downvotes: 0,
  comments: 0,
  tags: [],
});

test("J10: two trees in one page each own their store; neither disposes or sees the other", async () => {
  const { act, render, screen } = await testing();
  const { Tree, Probe, seen } = await modules();
  const a = harness(),
    b = harness();
  render(
    <Tree load={a.load as never}>
      <Probe name="a" />
    </Tree>,
  );
  render(
    <Tree load={b.load as never}>
      <Probe name="b" />
    </Tree>,
  );
  await act(async () => a.publish(ready(session("alice", 1))));
  await act(async () => b.publish(ready(session("bob", 1))));
  await screen.findByText("a: store");
  await screen.findByText("b: store");
  const sa = seen.a!,
    sb = seen.b!;
  assert.notEqual(sa, sb);
  assert.equal(sa.signal.aborted, false, "tree A's store survives tree B");
  assert.equal(sb.signal.aborted, false);
  sa.put("post", feedPost());
  assert.equal(sa.get("post", postId)?.upvotes, 3);
  assert.equal(sb.get("post", postId), undefined, "B never sees A's rows");
});

test("J10: a fresh same-UID login, an account switch and logout each start empty; an ended store ignores late writes", async () => {
  const { act, render, screen } = await testing();
  const { Tree, Probe, seen } = await modules();
  const h = harness();
  render(
    <Tree load={h.load as never}>
      <Probe name="tree" />
    </Tree>,
  );
  const first = session("alice", 1);
  await act(async () => h.publish(ready(first)));
  await screen.findByText("tree: store");
  const s1 = seen.tree!;
  s1.put("post", feedPost());
  // Republishing the same generation keeps the store.
  await act(async () => h.publish(ready(first)));
  assert.equal(seen.tree, s1);
  // Same UID, new generation.
  first.abort();
  await act(async () => h.publish({ kind: "checking" }));
  await screen.findByText("tree: none");
  await act(async () => h.publish(ready(session("alice", 2))));
  await screen.findByText("tree: store");
  const s2 = seen.tree!;
  assert.notEqual(s2, s1);
  assert.equal(s2.get("post", postId), undefined);
  // A's late response lands on A's own, ended store: nothing reaches the new one.
  s1.put("post", feedPost(9));
  assert.equal(s1.get("post", postId)?.upvotes, 3);
  assert.equal(s2.get("post", postId), undefined);
  await act(async () => h.publish({ kind: "guest" }));
  const guest = seen.tree!;
  assert.notEqual(guest, s2);
  assert.equal(guest.get("post", postId), undefined);
});

test("J10: Strict Mode's simulated remount keeps the store; a guest store is disposed when the member arrives", async () => {
  const { act, render, screen } = await testing();
  const { Tree, Probe, seen } = await modules();
  const h = harness();
  render(
    <React.StrictMode>
      <Tree load={h.load as never}>
        <Probe name="strict" />
      </Tree>
    </React.StrictMode>,
  );
  await act(async () => h.publish({ kind: "guest" }));
  await screen.findByText("strict: store");
  const guest = seen.strict!;
  assert.equal(guest.signal.aborted, false);
  guest.put("post", feedPost());
  assert.equal(guest.get("post", postId)?.upvotes, 3);
  await act(async () => h.publish(ready(session("alice", 1))));
  const member = seen.strict!;
  assert.notEqual(member, guest);
  assert.equal(member.signal.aborted, false);
  assert.equal(guest.signal.aborted, true, "the guest store is disposed");
  member.put("post", feedPost(5));
  assert.equal(member.get("post", postId)?.upvotes, 5);
});

test("J13: with cached data, a failed viewer read still offers retry; retry recovers", async () => {
  const { act, fireEvent, render, screen } = await testing();
  const { Tree, Probe, seen } = await modules();
  const { JobActions } = await import("../src/features/jobs/job-actions");
  const { PostActions } = await import("../src/features/posts/post-actions");
  let up = false;
  route = (method, path) => {
    if (!up) return json({}, 503);
    if (path === "/api/jobpostings/" + jobId)
      return json(jobDto({ upvotes: 4 }));
    if (path === "/api/posts/" + postId) return json(postDto({ upvotes: 8 }));
    return json({}, 404);
  };
  const h = harness();
  const view = render(
    <Tree load={h.load as never}>
      <Probe name="m" />
    </Tree>,
  );
  await act(async () => h.publish(ready(session("alice", 1))));
  await screen.findByText("m: store");
  // The feed loaded both earlier for this viewer.
  seen.m!.put("job", feedJob());
  seen.m!.put("post", feedPost());
  view.rerender(
    <Tree load={h.load as never}>
      <Probe name="m" />
      <JobActions id={jobId} self={"/job/" + jobId} />
      <PostActions
        postId={postId}
        votes={3}
        replies={1}
        self={"/posts/" + postId}
        shareUrl={"https://example.invalid/posts/" + postId}
      />
    </Tree>,
  );
  await screen.findByText(
    "Your application status could not be refreshed. Showing what you loaded earlier.",
  );
  await screen.findByText(
    "This post could not be refreshed. Showing what you loaded earlier.",
  );
  // The earlier copy stays usable.
  screen.getByRole("button", { name: "Apply for this job" });
  screen.getByRole("button", { name: "Upvote, 3 net votes" });
  up = true;
  for (const retry of screen.getAllByRole("button", { name: "Try again" }))
    fireEvent.click(retry);
  await screen.findByRole("button", { name: "Upvote, 8 net votes" });
  assert.equal(
    screen.queryAllByRole("button", { name: "Try again" }).length,
    0,
  );
  assert.equal(seen.m!.get("job", jobId)?.upvotes, 4);
});

test("J13: cold failure then recovery; a stale denial overrides cached data", async () => {
  const { act, fireEvent, render, screen } = await testing();
  const { Tree, Probe, seen } = await modules();
  const { JobActions } = await import("../src/features/jobs/job-actions");
  const { Unavailable } = await import("../src/features/posts/post-actions");
  let status = 503;
  route = (method, path) =>
    path === "/api/jobpostings/" + jobId && status === 200
      ? json(jobDto())
      : json({}, status);
  const h = harness();
  const view = render(
    <Tree load={h.load as never}>
      <Probe name="m" />
      <Unavailable kind="job" id={jobId} noun="job">
        <h1>Build oak bookshelves</h1>
        <JobActions id={jobId} self={"/job/" + jobId} />
      </Unavailable>
    </Tree>,
  );
  await act(async () => h.publish(ready(session("alice", 1))));
  await screen.findByText("Your application status is unavailable.");
  status = 200;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("button", { name: "Apply for this job" });
  view.unmount();
  // Stale denial: the feed's copy is cached, then this viewer's read is denied.
  status = 403;
  const h2 = harness();
  const denied = render(
    <Tree load={h2.load as never}>
      <Probe name="d" />
    </Tree>,
  );
  await act(async () => h2.publish(ready(session("alice", 2))));
  await screen.findByText("d: store");
  seen.d!.put("job", feedJob());
  denied.rerender(
    <Tree load={h2.load as never}>
      <Probe name="d" />
      <Unavailable kind="job" id={jobId} noun="job">
        <h1>Build oak bookshelves</h1>
        <JobActions id={jobId} self={"/job/" + jobId} />
      </Unavailable>
    </Tree>,
  );
  await screen.findByRole("heading", { name: "Job unavailable" });
  screen.getByText("This job is restricted.");
  assert.equal(!!screen.queryByText("Build oak bookshelves"), false);
  assert.equal(seen.d!.get("job", jobId), undefined);
});

test("K3/J13: a reply posted while the thread read fails, with its parent not cached, is shown and not reported as failed", async () => {
  const { act, fireEvent, render, screen, waitFor } = await testing();
  const { Tree, Probe, seen } = await modules();
  const { CommentScope, CommentForm, replyCopy } =
    await import("../src/features/comments");
  const { Thread } = await import("../src/features/posts/thread");
  const { threadComment } = await import("../src/contracts/discussion");
  const served = [
    { ...threadComment(commentDto(rootId, "Oil it twice.")), replies: [] },
  ];
  let thread = 503;
  const posted: string[] = [];
  route = (method, path) => {
    if (path === `/api/posts/${postId}/comments`)
      return thread === 200
        ? json([
            commentDto(rootId, "Oil it twice."),
            commentDto(replyId, "Three coats, sanded.", me),
          ])
        : json({}, thread);
    if (path === "/api/comments" && method === "POST") {
      posted.push(path);
      return json(commentDto(replyId, "Three coats, sanded.", me), 201);
    }
    return json({}, 404);
  };
  const h = harness();
  render(
    <Tree load={h.load as never}>
      <Probe name="c" />
      <CommentScope
        parent={{ kind: "post", id: postId }}
        self={"/posts/" + postId}
        served={served}
      >
        <Thread rows={served} empty="No replies yet." retry="#replies" />
        <CommentForm
          parent={{ kind: "post", id: postId }}
          self={"/posts/" + postId}
          copy={replyCopy}
        />
      </CommentScope>
    </Tree>,
  );
  await act(async () => h.publish(ready(session("alice", 1))));
  // Cold failure: the server-rendered rows show with a retry.
  await screen.findByText(/Votes and your own comment tools could not load/);
  screen.getByText("Oil it twice.");
  assert.equal(seen.c!.get("post", postId), undefined, "parent not cached");
  fireEvent.change(screen.getByLabelText("Your reply"), {
    target: { value: "Three coats, sanded." },
  });
  fireEvent.click(screen.getByText("Post reply"));
  await screen.findByText("Three coats, sanded.");
  await waitFor(() => {
    assert.equal(
      (screen.getByLabelText("Your reply") as HTMLTextAreaElement).value,
      "",
    );
  });
  assert.equal(posted.length, 1);
  // (Role queries are slow on this tree in jsdom; the alert regions are found directly.)
  for (const alert of document.querySelectorAll("[role=alert]"))
    assert.equal(alert.textContent, "", "a successful reply is not a failure");
  // The follow-up read failed too: the written reply and the served rows both stay.
  await screen.findByText(/Showing what you already loaded/);
  screen.getByText("Oil it twice.");
  // Recovery: the next read proves both rows, each shown once.
  thread = 200;
  fireEvent.click(screen.getByText("Try again"));
  // (Booleans only: inspecting a jsdom node in an assertion message never finishes.)
  await waitFor(() =>
    assert.equal(
      !!screen.queryByText(/Showing what you already loaded/),
      false,
    ),
  );
  assert.equal(screen.getAllByText("Three coats, sanded.").length, 1);
  assert.equal(screen.getAllByText("Oil it twice.").length, 1);
});

// #413 L3: a vote answered late takes only the vote from its answer. A reply count or an
// application confirmed while the vote was in flight is never replaced by the answer's older
// copy of them, for 200 and 409 answers, in the store, on the page and through Back.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as React from "react";
import { JSDOM } from "jsdom";
import { SessionOwner } from "../src/browser/session";
import { createEntityStore } from "../src/browser/entity-store";
import { projectJobPosting } from "../src/contracts/job";
import { projectFeedPost } from "../src/contracts/post";
import {
  countReplies,
  voteJobPosting,
  votePost,
} from "../src/features/posts/mutations";

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  { url: "http://localhost/job/x" },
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
  const library = await import("@testing-library/react");
  // The full unit run shares the CPU with every other suite: allow for a slow tick.
  library.configure({ asyncUtilTimeout: 5000 });
  return library;
}
afterEach(async () => (await testing()).cleanup());

const api = "https://api.example.invalid";
const jobId = "11111111-2222-4333-8444-555555555555";
const postId = "11111111-2222-4333-8444-555555555556";
const commentId = "11111111-2222-4333-8444-555555555557";
const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789a10";
const other = "8f5a6c1e-1b2c-4d3e-8f90-123456789a11";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const jobDto = (extra: Record<string, unknown> = {}) => ({
  id: jobId,
  title: "Build oak bookshelves",
  content: "A new shelf",
  author: { id: other, firstName: "Amr", lastName: "Salem" },
  area: "Maadi",
  budget: 12.5,
  comments: 0,
  upvotes: 0,
  downvotes: 0,
  isAppliedFor: false,
  ...extra,
});
const postDto = (extra: Record<string, unknown> = {}) => ({
  id: postId,
  title: "How do I oil oak shelves?",
  content: "Natural finish please.",
  author: { id: other, firstName: "Nour", lastName: "Test" },
  upvotes: 0,
  downvotes: 0,
  comments: 0,
  ...extra,
});
const memberSession = () =>
  new SessionOwner().begin({
    uid: "a",
    email: "a@example.invalid",
    emailVerified: true,
    getIdToken: async () => "a-token",
  });

for (const status of [200, 409] as const) {
  test(`L3: a job vote answered ${status} after a reply and an application keeps both`, async () => {
    const store = createEntityStore();
    store.put("job", projectJobPosting(jobDto()));
    const answer = deferred<Response>();
    const fetched = globalThis.fetch;
    globalThis.fetch = (() => answer.promise) as typeof fetch;
    try {
      const voting = voteJobPosting(
        store,
        memberSession(),
        api,
        store.get("job", jobId)!,
        "up",
      );
      await tick();
      countReplies(store, "job", jobId, 1);
      store.adjust("job", jobId, { type: "applied" });
      // The server answered the vote before the reply and the application landed.
      answer.resolve(
        status === 200
          ? json(jobDto({ upvotes: 1, isUpvoted: true }))
          : json({}, 409),
      );
      if (status === 200) await voting;
      else await assert.rejects(voting);
    } finally {
      globalThis.fetch = fetched;
    }
    const after = store.get("job", jobId)!;
    assert.deepEqual(
      {
        applied: after.applied,
        comments: after.comments,
        vote: after.vote,
        upvotes: after.upvotes,
      },
      status === 200
        ? { applied: true, comments: 1, vote: "up", upvotes: 1 }
        : { applied: true, comments: 1, vote: null, upvotes: 0 },
    );
  });

  test(`L3: a post vote answered ${status} after a reply keeps the reply count`, async () => {
    const store = createEntityStore();
    store.put("post", projectFeedPost(postDto()));
    const answer = deferred<Response>();
    const fetched = globalThis.fetch;
    globalThis.fetch = (() => answer.promise) as typeof fetch;
    try {
      const voting = votePost(
        store,
        memberSession(),
        api,
        store.get("post", postId)!,
        "down",
      );
      await tick();
      countReplies(store, "post", postId, 1);
      answer.resolve(
        status === 200
          ? json(postDto({ downvotes: 1, isDownvoted: true }))
          : json({}, 409),
      );
      if (status === 200) await voting;
      else await assert.rejects(voting);
    } finally {
      globalThis.fetch = fetched;
    }
    const after = store.get("post", postId)!;
    assert.deepEqual(
      { replies: after.replies, vote: after.vote, downvotes: after.downvotes },
      status === 200
        ? { replies: 1, vote: "down", downvotes: 1 }
        : { replies: 1, vote: null, downvotes: 0 },
    );
  });
}

test("L3: a read requested before the vote answer cannot replace the confirmed vote", () => {
  const store = createEntityStore();
  store.put("job", projectJobPosting(jobDto()));
  const read = store.begin("job");
  const pending = store.optimistic("job", jobId, {
    type: "vote",
    direction: "up",
  });
  pending.confirm(projectJobPosting(jobDto({ upvotes: 1, isUpvoted: true })));
  read([projectJobPosting(jobDto())]);
  assert.equal(store.get("job", jobId)?.vote, "up");
  assert.equal(store.get("job", jobId)?.upvotes, 1);
});

// ---- The page: JobVotes, the apply form and the question form share the viewer cache. ----

type Route = (req: Request) => Response | Promise<Response>;
let route: Route = () => json({}, 404);
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
  route(new Request(input, init))) as typeof fetch;

async function page() {
  const [access, entities, router, sessions] = await Promise.all([
    import("../src/features/access"),
    import("../src/features/entities"),
    import("next/dist/shared/lib/app-router-context.shared-runtime"),
    import("../src/browser/session"),
  ]);
  const stub = {
    back() {},
    forward() {},
    refresh() {},
    push() {},
    replace() {},
    prefetch() {},
  };
  let publish: ((state: unknown) => void) | undefined;
  const load = async () => ({
    watchAccess: ((next: (state: unknown) => void) => {
      publish = next;
      return { dispose() {} };
    }) as never,
  });
  let store: ReturnType<typeof entities.useEntityStore> = null;
  function Probe() {
    store = entities.useEntityStore();
    return null;
  }
  function Tree({ children }: { children: React.ReactNode }) {
    return (
      <router.AppRouterContext.Provider value={stub as never}>
        <access.AccessProvider load={load}>
          <entities.EntityScope>
            <Probe />
            {children}
          </entities.EntityScope>
        </access.AccessProvider>
      </router.AppRouterContext.Provider>
    );
  }
  return {
    Tree,
    store: () => store,
    async signIn() {
      for (let i = 0; !publish && i < 50; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      publish!({
        kind: "ready",
        session: new sessions.SessionOwner().begin({
          uid: "a",
          email: "a@example.invalid",
          emailVerified: true,
          getIdToken: async () => "a-token",
        }),
        profileId: me,
        origin: api,
        projects: {},
      });
    },
  };
}

for (const status of [200, 409] as const) {
  test(`L3: a vote answered ${status} after a question and an application keeps Apply closed, also after Back`, async () => {
    const { act, fireEvent, render, screen, waitFor } = await testing();
    const { JobActions, JobVotes, QuestionForm } =
      await import("../src/features/jobs/job-actions");
    const { CommentScope } = await import("../src/features/comments");
    const vote = deferred<Response>();
    let detail: "ok" | "down" = "ok";
    const sent: string[] = [];
    route = (req) => {
      const path = new URL(req.url).pathname;
      if (req.method !== "GET") sent.push(req.method + " " + path);
      if (req.method === "GET" && path === "/api/jobpostings/" + jobId)
        return detail === "ok" ? json(jobDto()) : json({}, 503);
      if (req.method === "GET" && path === `/api/jobPostings/${jobId}/comments`)
        return json([]);
      if (path === `/api/jobpostings/${jobId}/upvote`) return vote.promise;
      if (path === `/api/jobpostings/${jobId}/apply`)
        return new Response(null, { status: 200 });
      if (req.method === "POST" && path === "/api/comments")
        return json(
          {
            id: commentId,
            jobPostingId: jobId,
            authorId: me,
            author: { id: me, firstName: "Me" },
            content: "Is the oak solid?",
            upvotes: 0,
            downvotes: 0,
          },
          201,
        );
      return json({}, 404);
    };
    const p = await page();
    const self = "/job/" + jobId;
    const detailPage = (withActions: boolean) => (
      <p.Tree>
        {withActions && (
          <>
            <JobVotes id={jobId} votes={0} self={self} />
            <JobActions id={jobId} self={self} />
            <CommentScope parent={{ kind: "job", id: jobId }} self={self}>
              <QuestionForm id={jobId} self={self} />
            </CommentScope>
          </>
        )}
      </p.Tree>
    );
    const view = render(detailPage(true));
    await act(async () => p.signIn());
    await screen.findByRole("button", { name: "Apply for this job" });
    // The vote is sent and held.
    fireEvent.click(screen.getByRole("button", { name: /^Upvote job/ }));
    await waitFor(() =>
      assert.ok(sent.includes(`PATCH /api/jobpostings/${jobId}/upvote`)),
    );
    // Meanwhile the member applies and asks a question; both are confirmed.
    fireEvent.click(screen.getByRole("button", { name: "Apply for this job" }));
    fireEvent.change(screen.getByLabelText("Your price (USD)"), {
      target: { value: "120" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Send application/ }));
    await screen.findByText(/You applied for this job/);
    fireEvent.change(screen.getByLabelText("Add a comment"), {
      target: { value: "Is the oak solid?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send comment" }));
    await waitFor(() =>
      assert.equal(
        (screen.getByLabelText("Add a comment") as HTMLTextAreaElement).value,
        "",
      ),
    );
    const before = p.store()!.get("job", jobId)!;
    assert.deepEqual(
      [before.applied, before.comments, before.vote],
      [true, 1, "up"],
    );
    // The vote's answer was produced before the application and the question.
    await act(async () => {
      vote.resolve(
        status === 200
          ? json(jobDto({ upvotes: 1, isUpvoted: true }))
          : json({}, 409),
      );
      for (let i = 0; i < 20; i++) await tick();
    });
    const after = p.store()!.get("job", jobId)!;
    assert.deepEqual(
      [after.applied, after.comments, after.vote, after.upvotes],
      status === 200 ? [true, 1, "up", 1] : [true, 1, null, 0],
    );
    assert.equal(
      !!screen.queryByRole("button", { name: "Apply for this job" }),
      false,
      "Apply is not offered again",
    );
    // Back: leave the job and return while its refresh fails; the retained copy is shown.
    detail = "down";
    view.rerender(detailPage(false));
    view.rerender(detailPage(true));
    await screen.findByText(
      "Your application status could not be refreshed. Showing what you loaded earlier.",
    );
    screen.getByText(/You applied for this job/);
    assert.equal(
      !!screen.queryByRole("button", { name: "Apply for this job" }),
      false,
      "Apply stays closed after Back",
    );
    const back = p.store()!.get("job", jobId)!;
    assert.deepEqual([back.applied, back.comments], [true, 1]);
  });
}

test("L3: a comment vote answered late keeps an edit saved meanwhile; a failed vote reverts only the vote", async () => {
  const { act, fireEvent, render, screen, waitFor } = await testing();
  const { CommentScope, CommentTools, useThreadScope } =
    await import("../src/features/comments");
  for (const status of [200, 409] as const) {
    const vote = deferred<Response>();
    // The thread's re-read after the edit was requested before the vote was confirmed; it is
    // held and answered last, from the server's state at that moment.
    const reread = deferred<Response>();
    let reads = 0;
    const comment = (content: string, extra: Record<string, unknown> = {}) => ({
      id: commentId,
      postId,
      authorId: me,
      author: { id: me, firstName: "Me" },
      content,
      upvotes: 0,
      downvotes: 0,
      replies: [],
      ...extra,
    });
    // The server's state: the edit is stored; the vote is answered later from an older copy.
    let stored = "Oil it twice.";
    route = (req) => {
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === `/api/posts/${postId}/comments`)
        return reads++ === 0 ? json([comment(stored)]) : reread.promise;
      if (path === `/api/comments/${commentId}/upvote`) return vote.promise;
      if (req.method === "PATCH" && path === `/api/comments/${commentId}`) {
        stored = "Oil it three times.";
        return json(comment(stored));
      }
      return json({}, 404);
    };
    const p = await page();
    function Edited() {
      const scope = useThreadScope();
      return <p>Text: {scope?.member.get(commentId)?.content}</p>;
    }
    render(
      <p.Tree>
        <CommentScope
          parent={{ kind: "post", id: postId }}
          self={"/posts/" + postId}
        >
          <Edited />
          <CommentTools id={commentId} votes={0} root />
        </CommentScope>
      </p.Tree>,
    );
    await act(async () => p.signIn());
    await screen.findByRole("button", { name: "Edit" });
    fireEvent.click(screen.getByRole("button", { name: /^Upvote comment/ }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Edit comment"), {
      target: { value: "Oil it three times." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await screen.findByText("Text: Oil it three times.");
    // The edit's answer (no vote yet on the server) did not undo the pending vote.
    screen.getByRole("button", { name: "Upvote comment, 1 net votes" });
    await waitFor(() => assert.equal(reads, 2, "the re-read was requested"));
    await act(async () => {
      vote.resolve(
        status === 200
          ? json(comment("Oil it twice.", { upvotes: 1, isUpvoted: true }))
          : json({}, 409),
      );
      for (let i = 0; i < 20; i++) await tick();
    });
    await act(async () => {
      reread.resolve(json([comment("Oil it three times.")]));
      for (let i = 0; i < 20; i++) await tick();
    });
    await waitFor(() =>
      screen.getByRole("button", {
        name: `Upvote comment, ${status === 200 ? 1 : 0} net votes`,
      }),
    );
    screen.getByText("Text: Oil it three times.");
    (await testing()).cleanup();
  }
});

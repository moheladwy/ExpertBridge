// L7 / J19: action sign-in links (vote, apply, ask, reply, comment vote) return to the page the
// guest was on — its validated path, query and fragment — and change only an intentional target
// fragment. Both job aliases and both post aliases are covered.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as React from "react";
import { JSDOM } from "jsdom";
import * as returnTo from "../src/contracts/return-to";

const { safeReturn, withReturn } = returnTo;
// Looked up when used, so the component tests below fail on behaviour against a tree that
// predates the helper instead of failing to load.
const returnHere = (...args: Parameters<typeof returnTo.returnHere>) => {
  assert.equal(typeof returnTo.returnHere, "function", "returnHere exists");
  return returnTo.returnHere(...args);
};

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  { url: "http://localhost/home" },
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
// Guests read nothing private; any public read the widgets attempt is simply unavailable.
globalThis.fetch = (async () =>
  new Response("{}", {
    status: 404,
    headers: { "Content-Type": "application/json" },
  })) as typeof fetch;

async function testing() {
  return import("@testing-library/react");
}
afterEach(async () => (await testing()).cleanup());

const id = "424dc474-4537-4064-95d8-798dc2c80575";
const returnOf = (href: string | null) =>
  new URL(href ?? "", "https://x.invalid").searchParams.get("returnTo");

test("returnHere keeps the validated current address and changes only an intended fragment (L7)", () => {
  for (const alias of ["/job/", "/jobs/", "/posts/", "/feed/"]) {
    const self = alias + id;
    const here = self + "?ref=mail#questions";
    assert.equal(returnHere(here, self), here, alias + " vote/apply");
    assert.equal(
      returnHere(here, self, "#replies"),
      self + "?ref=mail#replies",
      alias + " reply",
    );
    assert.equal(
      returnHere(self + "?ref=mail", self, `#comment-${id}`),
      self + "?ref=mail#comment-" + id,
      alias + " comment vote without a current fragment",
    );
    // Legacy spellings and a trailing slash are the same document, canonicalized.
    assert.equal(
      returnHere(alias.toUpperCase() + id + "/?ref=mail#top", self),
      self + "?ref=mail#top",
    );
    // Every result is itself a consumable destination.
    assert.equal(safeReturn(returnHere(here, self)), here);
  }
  const self = "/jobs/" + id;
  // Another document (the other alias, a list, a stale address) never leaks its state.
  assert.equal(returnHere("/job/" + id + "?ref=mail", self), self);
  assert.equal(
    returnHere("/jobs?sort=new#x", self, "#questions"),
    self + "#questions",
  );
  // Hostile or unreadable current addresses fall back to the action's own document.
  for (const hostile of [
    "//evil.example/jobs/" + id,
    "https://evil.example" + self,
    "/jobs/" + id + "\\x",
    self + "?" + "q=".padEnd(700, "a"),
    null,
    undefined,
    "",
  ])
    assert.equal(returnHere(hostile, self, "#questions"), self + "#questions");
  // The action's own document must be valid; otherwise there is nothing to return to.
  assert.equal(returnHere(self + "?ref=mail", "/jobs/bad id"), "");
  assert.equal(
    withReturn("/login", returnHere(null, "/nowhere/" + id)),
    "/login",
  );
  // The fragment is encoded with the destination and decodes back exactly.
  assert.equal(
    returnOf(
      withReturn("/login", returnHere(self + "?ref=mail#questions", self)),
    ),
    self + "?ref=mail#questions",
  );
});

async function tree() {
  const [access, entities, router] = await Promise.all([
    import("../src/features/access"),
    import("../src/features/entities"),
    import("next/dist/shared/lib/app-router-context.shared-runtime"),
  ]);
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
  let publish: ((state: unknown) => void) | undefined;
  const load = async () => ({
    watchAccess: ((next: (state: unknown) => void) => {
      publish = next;
      return { dispose() {} };
    }) as never,
  });
  function Tree({ children }: { children: React.ReactNode }) {
    return (
      <router.AppRouterContext.Provider value={stub as never}>
        <access.AccessProvider load={load as never}>
          <Scope>{children}</Scope>
        </access.AccessProvider>
      </router.AppRouterContext.Provider>
    );
  }
  return {
    Tree,
    async guest() {
      for (let i = 0; !publish && i < 50; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(publish, "provider never subscribed");
      publish({ kind: "guest" });
    },
  };
}

async function at(address: string, run: () => Promise<void>) {
  const before = window.location.href;
  window.history.replaceState(null, "", address);
  try {
    await run();
  } finally {
    window.history.replaceState(null, "", before);
  }
}

test("job vote, apply and ask sign-in links keep ?ref and the fragment on both aliases (L7)", async () => {
  const { act, render, screen } = await testing();
  const { JobActions, JobVotes, QuestionForm } =
    await import("../src/features/jobs/job-actions");
  for (const alias of ["/job/", "/jobs/"]) {
    const self = alias + id;
    await at(self + "?ref=mail#questions", async () => {
      const { Tree, guest } = await tree();
      const view = render(
        <Tree>
          <JobVotes id={id} votes={0} self={self} />
          <JobActions id={id} self={self} />
          <QuestionForm id={id} self={self} />
        </Tree>,
      );
      await act(guest);
      const href = (name: string | RegExp) =>
        returnOf(screen.getByRole("link", { name }).getAttribute("href"));
      assert.equal(href(/Sign in to vote/), self + "?ref=mail#questions");
      assert.equal(href("Sign in to apply"), self + "?ref=mail#questions");
      assert.equal(
        href("Sign in to ask a question"),
        self + "?ref=mail#questions",
      );
      view.unmount();
    });
    // The intended target replaces whatever fragment the page had.
    await at(self + "?ref=mail#comment-x", async () => {
      const { Tree, guest } = await tree();
      const view = render(
        <Tree>
          <QuestionForm id={id} self={self} />
        </Tree>,
      );
      await act(guest);
      assert.equal(
        returnOf(
          screen
            .getByRole("link", { name: "Sign in to ask a question" })
            .getAttribute("href"),
        ),
        self + "?ref=mail#questions",
      );
      view.unmount();
    });
  }
});

test("post vote and reply sign-in links keep ?ref and the fragment on both aliases (L7)", async () => {
  const { act, render, screen } = await testing();
  const { PostActions, ReplyForm } =
    await import("../src/features/posts/post-actions");
  for (const alias of ["/posts/", "/feed/"]) {
    const self = alias + id;
    await at(self + "?ref=mail#questions", async () => {
      const { Tree, guest } = await tree();
      const view = render(
        <Tree>
          <PostActions
            postId={id}
            votes={0}
            replies={0}
            self={self}
            shareUrl={"https://example.invalid/posts/" + id}
          />
          <ReplyForm postId={id} self={self} />
        </Tree>,
      );
      await act(guest);
      const href = (name: string | RegExp) =>
        returnOf(screen.getByRole("link", { name }).getAttribute("href"));
      assert.equal(href(/Sign in to vote/), self + "?ref=mail#questions");
      assert.equal(href("Sign in to reply"), self + "?ref=mail#replies");
      view.unmount();
    });
  }
});

test("a link rendered for one document never returns to another one (L7)", async () => {
  const { act, render, screen } = await testing();
  const { JobActions } = await import("../src/features/jobs/job-actions");
  // A stale address (e.g. mid-navigation) is not this job: the job itself is the destination.
  await at("/home?ref=mail#top", async () => {
    const { Tree, guest } = await tree();
    const view = render(
      <Tree>
        <JobActions id={id} self={"/jobs/" + id} />
      </Tree>,
    );
    await act(guest);
    assert.equal(
      returnOf(
        screen
          .getByRole("link", { name: "Sign in to apply" })
          .getAttribute("href"),
      ),
      "/jobs/" + id,
    );
    view.unmount();
  });
});

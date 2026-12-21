// #413 J24: a real child render throw beside a dirty editor. Retries stay bounded even though
// every reset remounts the fallback, the manual escapes remain, nothing reloads on its own, and
// the typed text comes back after a successful retry.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as React from "react";
import { JSDOM, VirtualConsole } from "jsdom";

let reloads = 0;
const virtualConsole = new VirtualConsole();
virtualConsole.on("jsdomError", (error) => {
  if (/navigation/.test(error.message)) reloads++;
});
const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  {
    url: "http://localhost/jobs/424dc474-4537-4064-95d8-798dc2c80574",
    virtualConsole,
  },
);
Object.assign(globalThis, {
  window,
  self: window,
  document: window.document,
  localStorage: window.localStorage,
});
// React reports caught render errors on the console; they are the point of this test.
console.error = () => undefined;

const jobId = "424dc474-4537-4064-95d8-798dc2c80574";
const content = "one two three four five six seven eight nine ten";
async function testing() {
  return import("@testing-library/react");
}
afterEach(async () => (await testing()).cleanup());

/** A child that throws while rendering whenever the test arms it. */
const bomb = { armed: false, listeners: new Set<() => void>() };
function arm(value: boolean) {
  bomb.armed = value;
  for (const listener of bomb.listeners) listener();
}
function Bomb() {
  const armed = React.useSyncExternalStore(
    (listener) => {
      bomb.listeners.add(listener);
      return () => bomb.listeners.delete(listener);
    },
    () => bomb.armed,
  );
  if (armed) throw new Error("render failed");
  return <p>Related jobs</p>;
}
/** The shape of Next.js's route error boundary: reset re-renders the segment. */
class Boundary extends React.Component<
  {
    children: React.ReactNode;
    fallback: React.ComponentType<{ error: Error; reset: () => void }>;
  },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const Fallback = this.props.fallback;
    return this.state.error ? (
      <Fallback
        error={this.state.error}
        reset={() => this.setState({ error: null })}
      />
    ) : (
      this.props.children
    );
  }
}

async function page() {
  const { act, render, screen } = await testing();
  const { AppRouterContext } =
    await import("next/dist/shared/lib/app-router-context.shared-runtime");
  const { AccessProvider, useAccess } = await import("../src/features/access");
  const { SessionOwner } = await import("../src/browser/session");
  const { PostForm } = await import("../src/features/posts/post-form");
  const { CommentForm, questionCopy } =
    await import("../src/features/comments");
  const { default: RouteError } = await import("../src/app/error");
  let publish: ((state: unknown) => void) | undefined;
  const load = async () => ({
    watchAccess: ((next: (state: unknown) => void) => {
      publish = next;
      return { dispose() {} };
    }) as never,
  });
  const router = {
    push: () => undefined,
    replace: () => undefined,
    refresh: () => undefined,
    prefetch: () => undefined,
    back: () => undefined,
    forward: () => undefined,
  };
  function Editors() {
    const access = useAccess();
    if (access.kind !== "ready") return <p>{access.kind}</p>;
    return (
      <>
        <PostForm member={access} />
        <CommentForm
          parent={{ kind: "job", id: jobId }}
          self={"/jobs/" + jobId}
          copy={questionCopy}
        />
        <Bomb />
      </>
    );
  }
  render(
    <AppRouterContext.Provider value={router as never}>
      <AccessProvider load={load}>
        <Boundary fallback={RouteError}>
          <Editors />
        </Boundary>
      </AccessProvider>
    </AppRouterContext.Provider>,
  );
  for (let i = 0; !publish && i < 50; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await act(async () =>
    publish!({
      kind: "ready",
      session: new SessionOwner().begin({
        uid: "a",
        email: "a@example.invalid",
        emailVerified: true,
        getIdToken: async () => "a-token",
      }),
      profileId: "8f5a6c1e-1b2c-4d3e-8f90-123456789abc",
      origin: "https://api.example.invalid",
      projects: {},
    }),
  );
  return { act, screen };
}

test("a render throw beside a dirty editor: bounded retries across remounts, manual escapes, no reload (J24)", async () => {
  const { act, screen } = await page();
  const { fireEvent } = await testing();
  fireEvent.change(screen.getByLabelText("Add a comment"), {
    target: { value: "Is the oak solid or veneer?" },
  });
  reloads = 0;
  await act(async () => arm(true));
  await screen.findByRole("heading", { name: "Something went wrong" });
  // Each reset remounts the fallback when the child throws again.
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Something went wrong" });
  assert.ok(screen.queryByRole("button", { name: "Try again" }), "one left");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("heading", { name: "Something went wrong" });
  assert.equal(
    Boolean(screen.queryByRole("button", { name: "Try again" })),
    false,
    "no third attempt, even though every reset remounted the fallback",
  );
  assert.ok(screen.getByRole("button", { name: "Reload page" }));
  assert.equal(
    screen
      .getByRole("link", { name: "Go to the community" })
      .getAttribute("href"),
    "/home",
  );
  assert.equal(reloads, 0, "never reloads on its own");
});

test("a successful retry brings back what was typed in every editor (J24, J16)", async () => {
  arm(false);
  window.history.replaceState(null, "", "/posts/create");
  const { act, screen } = await page();
  const { fireEvent } = await testing();
  fireEvent.change(screen.getByLabelText("Question title"), {
    target: { value: "How do I oil oak shelves?" },
  });
  fireEvent.change(screen.getByLabelText("Details"), {
    target: { value: content },
  });
  fireEvent.change(screen.getByLabelText("Add a comment"), {
    target: { value: "Is the oak solid or veneer?" },
  });
  await act(async () => arm(true));
  await screen.findByRole("heading", { name: "Something went wrong" });
  arm(false);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Related jobs");
  assert.equal(
    (screen.getByLabelText("Question title") as HTMLInputElement).value,
    "How do I oil oak shelves?",
  );
  assert.equal(
    (screen.getByLabelText("Details") as HTMLTextAreaElement).value,
    content,
  );
  assert.equal(
    (screen.getByLabelText("Add a comment") as HTMLTextAreaElement).value,
    "Is the oak solid or veneer?",
  );
});

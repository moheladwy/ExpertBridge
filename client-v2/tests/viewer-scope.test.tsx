// J4, J19, J24: viewer isolation at the access layer, incomplete-member links and recovery.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as React from "react";
import { JSDOM, VirtualConsole } from "jsdom";

// jsdom cannot navigate: every page reload is reported here, so tests can count them.
let reloads = 0;
const virtualConsole = new VirtualConsole();
virtualConsole.on("jsdomError", (error) => {
  if (/navigation/.test(error.message)) reloads++;
  else console.error(error);
});
const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  { url: "http://localhost/profile/expert", virtualConsole },
);
Object.assign(globalThis, { window, self: window, document: window.document });

async function testing() {
  const [{ act, cleanup, fireEvent, render, screen }] = await Promise.all([
    import("@testing-library/react"),
  ]);
  return { act, cleanup, fireEvent, render, screen };
}
afterEach(async () => (await testing()).cleanup());

type Publish = (state: unknown) => void;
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
const ready = (s: ReturnType<typeof session>) => ({
  kind: "ready",
  session: s,
  profileId: "profile-" + s.uid,
  origin: "https://api.example.invalid",
  projects: {},
});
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
    /** Waits for the provider to subscribe, as the Firebase loader is asynchronous. */
    async publish(state: unknown) {
      for (let i = 0; !publish && i < 50; i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      assert.ok(publish, "provider never subscribed");
      publish(state);
    },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A viewer-scoped widget that keeps typed text and reports a late submission result. */
async function widget(pending: { promise: Promise<string> }[]) {
  const { useAccess } = await import("../src/features/access");
  return function Offer() {
    const access = useAccess();
    const [text, setText] = React.useState("");
    const [notice, setNotice] = React.useState("");
    if (access.kind !== "ready") return <p>{access.kind}</p>;
    return (
      <div>
        <p>viewer {access.session.uid}</p>
        <input
          aria-label="Offer title"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="button"
          onClick={() => {
            const work = pending.shift()!;
            work.promise.then(
              (value) => setNotice("Offer sent: " + value),
              () => setNotice("Offer failed"),
            );
          }}
        >
          Send
        </button>
        <p role="status">{notice}</p>
      </div>
    );
  };
}

test("A→B on an unchanged URL keeps no text, notice or late result of A (J4)", async () => {
  const { act, fireEvent, render, screen } = await testing();
  const { AccessProvider } = await import("../src/features/access");
  const success = deferred<string>(),
    failure = deferred<string>();
  const Offer = await widget([success, failure]);
  const { load, publish } = harness();
  render(
    <AccessProvider load={load}>
      <Offer />
    </AccessProvider>,
  );
  await screen.findByText("checking");
  const a = session("alice", 1);
  await act(async () => publish(ready(a)));
  fireEvent.change(screen.getByLabelText("Offer title"), {
    target: { value: "Alice's private brief" },
  });
  fireEvent.click(screen.getByText("Send"));
  // A is still the viewer for the second, delayed submission.
  fireEvent.click(screen.getByText("Send"));
  // Another tab switched accounts: checking keeps A's scope until B resolves.
  await act(async () => publish({ kind: "checking" }));
  await act(async () => publish(ready(session("bob", 2))));
  await screen.findByText("viewer bob");
  assert.equal(
    (screen.getByLabelText("Offer title") as HTMLInputElement).value,
    "",
  );
  // A's delayed success and failure settle under B and must not surface.
  await act(async () => {
    success.resolve("late");
    failure.reject(new Error("late"));
    await Promise.allSettled([success.promise, failure.promise]);
  });
  assert.equal(screen.getByRole("status").textContent, "");
  assert.equal(screen.queryByText(/Alice/), null);
});

test("a fresh same-UID login is a new viewer; the same session is not (J4)", async () => {
  const { act, fireEvent, render, screen } = await testing();
  const { AccessProvider } = await import("../src/features/access");
  const late = deferred<string>();
  const Offer = await widget([late]);
  const { load, publish } = harness();
  render(
    <AccessProvider load={load}>
      <Offer />
    </AccessProvider>,
  );
  const first = session("alice", 1);
  await act(async () => publish(ready(first)));
  const input = () => screen.getByLabelText("Offer title") as HTMLInputElement;
  fireEvent.change(input(), { target: { value: "draft one" } });
  // Republishing the same session (no new generation) keeps mounted work.
  await act(async () => publish(ready(first)));
  assert.equal(input().value, "draft one");
  fireEvent.click(screen.getByText("Send"));
  // Same UID, new generation (fresh sign-in): nothing of the old session survives.
  await act(async () => publish({ kind: "checking" }));
  await act(async () => publish(ready(session("alice", 2))));
  assert.equal(input().value, "");
  await act(async () => {
    late.resolve("old generation");
    await late.promise;
  });
  assert.equal(screen.getByRole("status").textContent, "");
  // Logout then a guest: a remount again, and no carried text.
  fireEvent.change(input(), { target: { value: "draft two" } });
  await act(async () => publish({ kind: "guest" }));
  await act(async () => publish(ready(session("alice", 3))));
  assert.equal(input().value, "");
});

test("public input typed while the session restores is kept when the first session arrives (J4)", async () => {
  const { act, fireEvent, render, screen } = await testing();
  const { AccessProvider } = await import("../src/features/access");
  function Search() {
    const [query, setQuery] = React.useState("");
    return (
      <input
        aria-label="Search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
    );
  }
  const { load, publish } = harness();
  render(
    <AccessProvider load={load}>
      <Search />
    </AccessProvider>,
  );
  const box = () => screen.getByLabelText("Search") as HTMLInputElement;
  fireEvent.change(box(), { target: { value: "oak shelves" } });
  await act(async () => publish(ready(session("alice", 1))));
  assert.equal(box().value, "oak shelves");
  // Leaving that session clears it.
  await act(async () => publish({ kind: "guest" }));
  assert.equal(box().value, "");
});

test("in-memory drafts are cleared when the owner changes, kept for the same owner (J4, J16)", async () => {
  const { act, render } = await testing();
  const { AccessProvider, useDraftScope } =
    await import("../src/features/access");
  const { draftStore } = await import("../src/browser/drafts");
  const seen: { owner: string | null; text: string | null }[] = [];
  function Probe() {
    const { owner, memory } = useDraftScope();
    const store = owner
      ? draftStore({
          owner,
          name: "offer",
          memory,
          validate: (x): x is string => typeof x === "string",
        })
      : null;
    seen.push({ owner, text: store?.read() ?? null });
    React.useEffect(() => {
      if (owner === "alice" && !store?.read()) store?.save("kept in memory");
    });
    return null;
  }
  const { load, publish } = harness();
  render(
    <AccessProvider load={load}>
      <Probe />
    </AccessProvider>,
  );
  await act(async () => publish(ready(session("alice", 1))));
  // BFCache restore: same owner, new generation; the draft is still there.
  await act(async () => publish({ kind: "checking" }));
  await act(async () => publish(ready(session("alice", 2))));
  assert.equal(seen.at(-1)!.text, "kept in memory");
  await act(async () => publish({ kind: "checking" }));
  await act(async () => publish(ready(session("bob", 3))));
  assert.deepEqual(seen.at(-1), { owner: "bob", text: null });
  await act(async () => publish(ready(session("alice", 4))));
  assert.equal(seen.at(-1)!.text, null, "logout or switch discards memory");
});

test("a stale sign-in chunk is retried a bounded number of times, then offers recovery (J24)", async () => {
  const { act, fireEvent, render, screen } = await testing();
  const { AccessProvider, useAccess, importDelays } =
    await import("../src/features/access");
  const { AccountProblem } = await import("../src/features/account/status");
  let calls = 0,
    broken = true;
  reloads = 0;
  let publish: Publish = () => undefined;
  const load = async () => {
    calls++;
    if (broken)
      throw Object.assign(new Error("Loading chunk 412 failed."), {
        name: "ChunkLoadError",
      });
    return {
      watchAccess: ((next: Publish) => {
        publish = next;
        return { dispose() {} };
      }) as never,
    };
  };
  function Shell() {
    const access = useAccess();
    return (
      <>
        <p>state {access.kind}</p>
        <AccountProblem access={access} />
      </>
    );
  }
  render(
    <AccessProvider load={load}>
      <Shell />
    </AccessProvider>,
  );
  await screen.findByText(/could not load sign-in/, undefined, {
    timeout: 4000,
  });
  assert.equal(calls, importDelays.length + 1, "bounded automatic retries");
  assert.equal(
    screen.queryByText("Sign-in is unavailable on this site."),
    null,
  );
  assert.equal(reloads, 0, "never reloads on its own");
  broken = false;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("state checking");
  await act(async () => publish({ kind: "guest" }));
  await screen.findByText("state guest");
  assert.equal(calls, importDelays.length + 2);
  assert.equal(reloads, 0);
});

test("missing configuration is not retried and offers a safe way out (J24)", async () => {
  const { render, screen } = await testing();
  const { AccessProvider, useAccess } = await import("../src/features/access");
  const { AccountProblem } = await import("../src/features/account/status");
  let calls = 0;
  const load = async () => {
    calls++;
    return {
      watchAccess: (() => {
        throw Object.assign(new Error("Missing configuration"), {
          name: "MissingConfiguration",
        });
      }) as never,
    };
  };
  function Shell() {
    return <AccountProblem access={useAccess()} />;
  }
  render(
    <AccessProvider load={load}>
      <Shell />
    </AccessProvider>,
  );
  await screen.findByText("Sign-in is unavailable on this site.");
  assert.equal(calls, 1);
  assert.equal(screen.queryByRole("button", { name: "Try again" }), null);
  assert.equal(
    screen
      .getByRole("link", { name: "Go to the home page" })
      .getAttribute("href"),
    "/",
  );
});

test("render errors get bounded retry and manual escapes, never an automatic reload (J24)", async () => {
  const { fireEvent, render, screen } = await testing();
  const { default: RouteError } = await import("../src/app/error");
  let resets = 0;
  reloads = 0;
  const view = render(
    <RouteError error={new Error("render failed")} reset={() => resets++} />,
  );
  await screen.findByRole("heading", { name: "Something went wrong" });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  assert.equal(resets, 2);
  assert.equal(screen.queryByRole("button", { name: "Try again" }), null);
  assert.equal(reloads, 0);
  fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
  assert.equal(reloads, 1);
  assert.equal(
    screen
      .getByRole("link", { name: "Go to the community" })
      .getAttribute("href"),
    "/home",
  );
  view.unmount();
  render(
    <RouteError
      error={Object.assign(new Error("Loading chunk 9 failed."), {
        name: "ChunkLoadError",
      })}
      reset={() => resets++}
    />,
  );
  await screen.findByRole("heading", { name: "ExpertBridge has been updated" });
  const { default: GlobalError } = await import("../src/app/global-error");
  const { renderToStaticMarkup } = await import("react-dom/server");
  assert.match(
    renderToStaticMarkup(
      <GlobalError
        error={new Error("layout failed")}
        reset={() => undefined}
      />,
    ),
    /^<html lang="en">(<head><\/head>)?<body[^>]*>.*Something went wrong.*Try again/,
  );
});

test("an incomplete member on a project gets completion links that return there (J19)", async () => {
  const { act, render, screen } = await testing();
  const { AccessProvider } = await import("../src/features/access");
  const { ProjectAccess } = await import("../src/features/project-access");
  const { load, publish } = harness();
  render(
    <AccessProvider load={load}>
      <ProjectAccess id="Proj-42" />
    </AccessProvider>,
  );
  const s = session("carol", 1);
  await act(async () =>
    publish({
      kind: "onboarding",
      session: s,
      profileId: "p",
      origin: "https://api.example.invalid",
    }),
  );
  assert.equal(
    screen
      .getByRole("link", { name: "Complete your profile" })
      .getAttribute("href"),
    "/onboarding?returnTo=%2Fmy-jobs%2FProj-42",
  );
  await act(async () =>
    publish({ kind: "verify", email: "carol@example.invalid" }),
  );
  assert.equal(
    screen
      .getByRole("link", { name: "Verify your email" })
      .getAttribute("href"),
    "/verify-email?returnTo=%2Fmy-jobs%2FProj-42",
  );
});

test("project completion links keep the project's query and fragment (J19)", async () => {
  const { act, render, screen } = await testing();
  const { AccessProvider } = await import("../src/features/access");
  const { ProjectAccess } = await import("../src/features/project-access");
  const { safeReturn } = await import("../src/contracts/return-to");
  const before = window.location.href;
  window.history.replaceState(null, "", "/my-jobs/Proj-42?tab=chat#message-7");
  try {
    const { load, publish } = harness();
    render(
      <AccessProvider load={load}>
        <ProjectAccess id="Proj-42" />
      </AccessProvider>,
    );
    await act(async () =>
      publish({
        kind: "onboarding",
        session: session("carol", 1),
        profileId: "p",
        origin: "https://api.example.invalid",
      }),
    );
    const href = screen
      .getByRole("link", { name: "Complete your profile" })
      .getAttribute("href")!;
    const target = new URL(href, "https://x.invalid").searchParams.get(
      "returnTo",
    );
    assert.equal(target, "/my-jobs/Proj-42?tab=chat#message-7");
    assert.equal(safeReturn(target), target, "a valid, consumable destination");
    await act(async () =>
      publish({ kind: "verify", email: "carol@example.invalid" }),
    );
    assert.equal(
      screen
        .getByRole("link", { name: "Verify your email" })
        .getAttribute("href"),
      "/verify-email?returnTo=" +
        encodeURIComponent("/my-jobs/Proj-42?tab=chat#message-7"),
    );
  } finally {
    window.history.replaceState(null, "", before);
  }
});

// Shared jsdom harness for editor tests (#413 L4, L5): the real AccessProvider, viewer cache
// and router context, a recording fetch, held responses and sign-in as a new session
// generation. Import it first: it installs the DOM globals the React modules need.
import assert from "node:assert/strict";
import * as React from "react";
import { JSDOM } from "jsdom";

const { window } = new JSDOM(
  "<!doctype html><html lang='en'><body></body></html>",
  { url: "http://localhost/home", pretendToBeVisual: true },
);
Object.assign(globalThis, {
  window,
  self: window,
  document: window.document,
  localStorage: window.localStorage,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
});
Object.assign(process.env, {
  NEXT_PUBLIC_API_URL: "https://api.example.invalid",
  NEXT_PUBLIC_MEDIA_ORIGIN: "https://storage.example.invalid",
  NEXT_PUBLIC_MEDIA_CACHE_CONTROL: "public,max-age=31536000",
  NEXT_PUBLIC_MEDIA_MAX_SIZE: "157286400",
});
// React reports caught render errors on the console; recovery tests throw on purpose.
if (!process.env.SHOW_ERRORS) console.error = () => undefined;

export { window };
export const origin = "https://api.example.invalid";
export const me = "8f5a6c1e-1b2c-4d3e-8f90-123456789abc";
export const other = "8f5a6c1e-1b2c-4d3e-8f90-123456789a11";
export const content = "one two three four five six seven eight nine ten";

export async function testing() {
  const library = await import("@testing-library/react");
  // The full unit run shares the CPU with every other suite: allow for a slow tick.
  library.configure({ asyncUtilTimeout: 5000 });
  return library;
}
export const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
export async function settle(times = 20) {
  const { act } = await testing();
  await act(async () => {
    for (let i = 0; i < times; i++) await tick();
  });
}
export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export type Sent = { method: string; path: string; body: unknown };
export type Route = (req: Request) => Promise<Response> | Response;

/** Global fetch, the access provider, the per-tree viewer cache and a router that records moves. */
export async function harness(route: Route) {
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
  const { PathnameContext, SearchParamsContext } =
    await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
  const { AccessProvider } = await import("../src/features/access");
  const { EntityScope } = await import("../src/features/entities");
  const { SessionOwner } = await import("../src/browser/session");
  const owner = new SessionOwner();
  let publish: ((state: unknown) => void) | undefined;
  const load = async () => ({
    watchAccess: ((next: (state: unknown) => void) => {
      publish = next;
      return { dispose() {} };
    }) as never,
  });
  const params = new URLSearchParams(window.location.search);
  function Shell({ children }: { children: React.ReactNode }) {
    return (
      <AppRouterContext.Provider value={router as never}>
        <PathnameContext.Provider value={window.location.pathname}>
          <SearchParamsContext.Provider value={params}>
            <AccessProvider load={load}>
              <EntityScope>{children}</EntityScope>
            </AccessProvider>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    );
  }
  const { act } = await testing();
  async function show(state: unknown) {
    for (let i = 0; !publish && i < 50; i++)
      await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(publish, "provider never subscribed");
    await act(async () => publish!(state));
  }
  return {
    sent,
    moves,
    Shell,
    show,
    /**
     * Sign `uid` in as a new session generation. The same `signedInAt` is the same login
     * resumed (a BFCache restore or a lock); a different one is a fresh sign-in.
     */
    async signIn(uid: string, signedInAt = "Mon, 21 Dec 2026 10:00:00 GMT") {
      const session = owner.begin({
        uid,
        email: uid + "@example.invalid",
        emailVerified: true,
        displayName: null,
        metadata: { lastSignInTime: signedInAt },
        getIdToken: async () => uid + "-token",
      });
      await show({ kind: "checking" });
      await show({
        kind: "ready",
        session,
        profileId: me,
        origin,
        projects: {},
      });
      return session;
    },
    async signOut() {
      owner.clear();
      await show({ kind: "guest" });
    },
  };
}

/** Render `children` only for a signed-in member (as the app's member gate does). */
export async function memberOnly(
  render: (member: never) => React.ReactNode,
): Promise<React.FC> {
  const { useAccess } = await import("../src/features/access");
  return function Host() {
    const access = useAccess();
    if (access.kind !== "ready") return <p>{access.kind}</p>;
    return <>{render(access as never)}</>;
  };
}

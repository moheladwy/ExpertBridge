"use client";
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Access } from "@/browser/coordinator";
import type { watchAccess } from "@/browser/firebase";
import {
  localBackend,
  memoryBackend,
  sweepDrafts,
  type DraftBackend,
} from "@/browser/drafts";

export type Actions = ReturnType<typeof watchAccess>;
/** `missing`: build-time settings are absent. `load`: the sign-in code could not be fetched. */
export type AccessState =
  Access | { kind: "configuration"; cause: "missing" | "load" };
export type Loader = () => Promise<{ watchAccess: typeof watchAccess }>;
const loadFirebase: Loader = () => import("@/browser/firebase");
/** Automatic re-imports after a failed chunk load. The page itself is never reloaded. */
export const importDelays = [250, 1000];

type Value = {
  access: AccessState;
  actions: () => Actions | null;
  retry: () => void;
  drafts: {
    owner: string | null;
    memory: DraftBackend;
    sensitive: DraftBackend;
  };
};
const Context = createContext<Value | null>(null);

export type Scope = { key: number; principal: string | null };
/**
 * Viewer scope of the mounted tree. When a session ends or is replaced (another account, a fresh
 * login at the same UID, logout or any unresolved state), everything under the provider is
 * remounted, so no text, flag, result, notice or pending continuation of that viewer survives.
 * `checking` keeps the scope until the next identity resolves. A tree that never had a
 * principal (guest or initial check) only holds public, credential-free state, so it is kept
 * when the first session arrives: what a visitor typed while the session restored is not lost.
 */
export function scopeOf(
  state: AccessState,
  previous: Scope,
  boot: number,
): Scope {
  if (state.kind === "checking") return previous;
  const principal =
    state.kind === "ready" || state.kind === "onboarding"
      ? `${boot}:${state.session.key}`
      : null;
  if (principal === previous.principal) return previous;
  return {
    key: previous.principal === null ? previous.key : previous.key + 1,
    principal,
  };
}
/** Draft owner: a verified UID or the guest scope; null while unknown. */
function ownerOf(state: AccessState, previous: string | null) {
  if (state.kind === "ready" || state.kind === "onboarding")
    return state.session.uid;
  if (state.kind === "guest") return "guest";
  if (state.kind === "checking") return previous;
  return null;
}
/**
 * The login that private in-memory work belongs to: the UID with its sign-in time, so a fresh
 * sign-in at the same UID is a different login (never the UID alone). Unresolved states keep
 * the memory suspended: no editor can read it (the owner is null) and nothing is cleared until
 * the next identity is known, which restores it only for the same login.
 */
function loginOf(state: AccessState, previous: string | null) {
  if (state.kind === "ready" || state.kind === "onboarding") {
    // Every Session from SessionOwner carries its login; a structural stand-in without one
    // is scoped to its UID.
    const { session } = state;
    return (session as { login?: string }).login ?? session.uid;
  }
  if (state.kind === "guest") return "guest";
  if (state.kind === "checking") return previous;
  return null;
}

/** The single owner of Firebase in the page. It loads only after hydration. */
export function AccessProvider({
  children,
  load = loadFirebase,
}: {
  children: ReactNode;
  load?: Loader;
}) {
  const [view, setView] = useState<{
    access: AccessState;
    scope: Scope;
    owner: string | null;
    sensitive: DraftBackend;
  }>(() => ({
    access: { kind: "checking" },
    scope: { key: 0, principal: null },
    owner: null,
    sensitive: memoryBackend(),
  }));
  const [attempt, setAttempt] = useState(0);
  const actions = useRef<Actions | null>(null);
  const boots = useRef(0);
  const scope = useRef<Scope>({ key: 0, principal: null });
  const owner = useRef<string | null>(null);
  const login = useRef<string | null>(null);
  const lastLogin = useRef<string | null>(null);
  const [memory] = useState(memoryBackend);
  // Sensitive unsent work (offers, applications, messages, profile edits, attachments) lives
  // in memory of one session generation: a route retry keeps it, while any new generation
  // (a BFCache restore or lock resume, a fresh sign-in, another account) or logout starts
  // empty, so an ambiguous resume never brings it back.
  const sensitive = useRef<DraftBackend>(view.sensitive);
  const show = useCallback(
    (state: AccessState, boot: number) => {
      const before = scope.current.principal;
      scope.current = scopeOf(state, scope.current, boot);
      if (scope.current.principal !== before)
        sensitive.current = memoryBackend();
      owner.current = ownerOf(state, owner.current);
      login.current = loginOf(state, login.current);
      // In-memory drafts and attachments never cross to another account, to a guest after
      // logout, or to a fresh sign-in at the same UID.
      if (login.current !== null && login.current !== lastLogin.current) {
        if (lastLogin.current !== null) memory.clear();
        lastLogin.current = login.current;
      }
      setView({
        access: state,
        scope: scope.current,
        owner: owner.current,
        sensitive: sensitive.current,
      });
    },
    [memory],
  );
  // Expired, other-version and unversioned preview drafts never outlive a page load.
  useEffect(() => {
    sweepDrafts(localBackend());
  }, []);
  useEffect(() => {
    let active = true;
    let handle: Actions | null = null;
    const boot = ++boots.current;
    const running = () => active;
    void (async () => {
      let loaded: Awaited<ReturnType<Loader>> | undefined;
      const delays = importDelays.values();
      while (!loaded) {
        try {
          loaded = await load();
        } catch {
          if (!running()) return;
          const delay = delays.next();
          if (delay.done) {
            show({ kind: "configuration", cause: "load" }, boot);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, delay.value));
          if (!running()) return;
        }
      }
      if (!running()) return;
      try {
        handle = loaded.watchAccess((state) => {
          if (running()) show(state, boot);
        });
        actions.current = handle;
      } catch (error) {
        if (running())
          show(
            {
              kind: "configuration",
              cause:
                error instanceof Error && error.name === "MissingConfiguration"
                  ? "missing"
                  : "load",
            },
            boot,
          );
      }
    })();
    return () => {
      active = false;
      handle?.dispose();
      if (actions.current === handle) actions.current = null;
    };
  }, [load, attempt, show]);
  const get = useCallback(() => actions.current, []);
  const retry = useCallback(() => {
    if (actions.current) return;
    show({ kind: "checking" }, boots.current);
    setAttempt((n) => n + 1);
  }, [show]);
  const value = useMemo(
    () => ({
      access: view.access,
      actions: get,
      retry,
      drafts: { owner: view.owner, memory, sensitive: view.sensitive },
    }),
    [view, get, retry, memory],
  );
  return (
    <Context.Provider value={value}>
      <Fragment key={view.scope.key}>{children}</Fragment>
    </Context.Provider>
  );
}

function useValue() {
  const value = useContext(Context);
  if (!value) throw Error("AccessProvider is missing");
  return value;
}

export function useAccess() {
  return useValue().access;
}

/** Load the sign-in code again after a failed (for example stale) chunk; no page reload. */
export function useAccessRetry() {
  return useValue().retry;
}

/**
 * The per-tree in-memory draft backends and the current draft owner, for `draftStore` from
 * `@/browser/drafts`. `memory` belongs to one login (cleared when the owner or the login
 * changes); `sensitive` belongs to one session generation (replaced whenever it ends).
 */
export function useDraftScope() {
  return useValue().drafts;
}

/** Run one auth action at a time and translate failures into safe copy. */
export function useAttempt() {
  const { actions } = useValue();
  const [pending, busy] = useState(false);
  const [message, say] = useState("");
  const [tone, setTone] = useState<"info" | "error">("info");
  const running = useRef(false);
  const attempt = useCallback(
    async (work: (a: Actions) => Promise<unknown>, success = "") => {
      const current = actions();
      if (!current || running.current) return false;
      running.current = true;
      busy(true);
      say("");
      try {
        await work(current);
        setTone("info");
        say(success);
        return true;
      } catch (error) {
        const { describeAuthError } = await import("@/browser/auth-errors");
        setTone("error");
        say(describeAuthError(error));
        return false;
      } finally {
        running.current = false;
        busy(false);
      }
    },
    [actions],
  );
  return { pending, message, tone, attempt, say };
}

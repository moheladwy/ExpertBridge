import {
  bootstrap,
  reconcile,
  recordBinding,
  type Enrollment,
  type Ledger,
} from "./bootstrap";
import { SessionOwner, type Principal, type Session } from "./session";
import { projectStore, type Transport } from "./project-store";
export type { Enrollment };
export type Identity = Principal & { metadata: { lastSignInTime?: string } };
export type Access =
  | {
      kind:
        "checking" | "guest" | "conflict" | "unavailable" | "denied" | "reauth";
    }
  | { kind: "verify"; email: string; enrollment?: Enrollment }
  | { kind: "onboarding"; session: Session; profileId: string; origin: string }
  | {
      kind: "ready";
      session: Session;
      profileId: string;
      projects: ReturnType<typeof projectStore>;
      origin: string;
    };

/**
 * A fresh sign-in at the same UID changes `lastSignInTime` (Firebase copies it into the same
 * User object), so continuity needs both the object and this fingerprint, never the UID alone.
 */
export function fingerprint(user: Identity | null) {
  return user
    ? JSON.stringify([
        user.uid,
        user.email,
        user.emailVerified,
        user.metadata.lastSignInTime,
        user.displayName ?? null,
      ])
    : "";
}

export function coordinator(
  origin: string,
  publish: (state: Access) => void,
  send: Transport = fetch,
) {
  const owner = new SessionOwner();
  // Per mounted tree, never module-wide: identity writes confirmed here and sign-up outcomes.
  const ledger: Ledger = new Map();
  let enrollment: (Enrollment & { uid: string }) | undefined;
  let disposed = false,
    paused = false;
  let last: Identity | null | undefined;
  let marker = "";
  let shown: { uid: string; email: string } | undefined;
  // While identity is re-checked or changed, token requests wait; a replaced session then
  // fails them. Every hold is separate: one released hold never releases another (a tab
  // switch during a pending sign-out must not let a queued request through).
  const holds = new Set<symbol>();
  let waiters: (() => void)[] = [];
  function wake() {
    if (holds.size) return;
    const ready = waiters;
    waiters = [];
    for (const go of ready) go();
  }
  const idle = async () => {
    // These waiters only resolve, when the final hold ends or the owner is disposed.
    while (holds.size) await new Promise<void>((go) => waiters.push(go));
  };
  function clear() {
    last = undefined;
    shown = undefined;
    owner.clear();
  }
  function fence(base: Session): Session {
    return Object.freeze({
      ...base,
      async token(force = false) {
        await idle();
        return base.token(force);
      },
    });
  }
  function showVerify(uid: string, email: string) {
    shown = { uid, email };
    publish({
      kind: "verify",
      email,
      ...(enrollment?.uid === uid
        ? {
            enrollment: {
              ...(enrollment.binding && { binding: enrollment.binding }),
              ...(enrollment.mail && { mail: enrollment.mail }),
            },
          }
        : {}),
    });
  }
  async function observe(user: Identity | null) {
    if (disposed || paused) return;
    const next = fingerprint(user);
    if (last === user && marker === next) return;
    clear();
    last = user;
    marker = next;
    if (!user) {
      publish({ kind: "guest" });
      return;
    }
    const session = fence(owner.begin(user));
    publish({ kind: "checking" });
    try {
      const account = await bootstrap(session, origin, { send });
      session.assertCurrent();
      if (account.kind === "ready" || account.kind === "onboarding") {
        // A 419 recovery already wrote the identity; an uncertain write is never replayed in
        // the same session, and a confirmed one is not repeated.
        if (account.bound) recordBinding(ledger, session.uid, account.bound);
        else void reconcile(session, origin, send, ledger);
      }
      if (account.kind === "ready")
        publish({
          kind: "ready",
          origin,
          profileId: account.profileId,
          session,
          projects: projectStore(session, origin, account.profileId, send),
        });
      else if (account.kind === "onboarding")
        publish({
          kind: "onboarding",
          origin,
          profileId: account.profileId,
          session,
        });
      else if (account.kind === "verify")
        showVerify(session.uid, session.email ?? "");
      else publish({ kind: account.kind });
    } catch {
      if (!session.signal.aborted) publish({ kind: "unavailable" });
    }
  }
  return {
    observe,
    get suspended() {
      return paused && !disposed;
    },
    /** BFCache or an explicit reload: private views end; the next identity gets a new generation. */
    suspend() {
      if (!disposed) {
        paused = true;
        clear();
        publish({ kind: "checking" });
      }
    },
    resume(user: Identity | null) {
      paused = false;
      clear();
      return observe(user);
    },
    /**
     * Hold private requests while identity is compared again or changed; mounted work is kept.
     * Returns the release for this hold only; requests continue once no hold remains.
     */
    hold() {
      if (disposed) return () => undefined;
      const id = Symbol("hold");
      holds.add(id);
      return () => {
        if (holds.delete(id)) wake();
      };
    },
    /**
     * Keep the session only for the same User object with the same fingerprint. Otherwise the
     * old generation is fenced before this hold is released and any held request may continue.
     */
    async confirm(user: Identity | null, release: () => void) {
      const pending = observe(user);
      release();
      await pending;
    },
    /** Record what sign-up achieved for this UID and refresh C26 if it is showing. */
    enroll(uid: string, update: Partial<Enrollment>) {
      if (disposed) return;
      enrollment = {
        ...(enrollment?.uid === uid ? enrollment : {}),
        ...update,
        uid,
      };
      if (shown?.uid === uid) showVerify(uid, shown.email);
    },
    dispose() {
      disposed = true;
      clear();
      holds.clear();
      wake();
    },
  };
}
export type Runtime = ReturnType<typeof coordinator>;

type Auth = {
  authStateReady(): Promise<void>;
  readonly currentUser: Identity | null;
};
type Lifecycle = {
  window: EventTarget;
  document: EventTarget & { readonly hidden: boolean };
  /** Lets the SDK apply another tab's change before identity is compared. */
  settle?: () => Promise<void>;
};

/**
 * Page lifecycle policy. Ordinary hide/show keeps a proven continuous owner: no new generation,
 * no profile read, nothing unmounted. BFCache restore suspends private work and starts a new
 * generation. A cross-tab storage change holds private requests until identity is compared.
 */
export function watchLifecycle(
  runtime: Runtime,
  auth: Auth,
  {
    window: win,
    document: doc,
    settle = () => new Promise((resolve) => setTimeout(resolve, 50)),
  }: Lifecycle,
) {
  let closed = false,
    revision = 0;
  function pause() {
    revision++;
    runtime.suspend();
  }
  async function restore() {
    pause();
    const pass = revision;
    await auth.authStateReady();
    if (!closed && pass === revision && !doc.hidden)
      await runtime.resume(auth.currentUser);
  }
  /** Compare identity under this caller's own hold; a suspension meanwhile owns the next step. */
  const settled = async (pass: number, release: () => void) => {
    if (!closed && pass === revision)
      await runtime.confirm(auth.currentUser, release);
    else release();
  };
  const recheck = async (wait: boolean) => {
    const pass = revision;
    const release = runtime.hold();
    try {
      await auth.authStateReady();
      if (wait) await settle();
    } finally {
      await settled(pass, release);
    }
  };
  function visible() {
    if (doc.hidden) return;
    // A suspension that could not finish while hidden completes now.
    if (runtime.suspended) void restore();
    else void recheck(false);
  }
  function pagehide(event: Event) {
    if ((event as PageTransitionEvent).persisted) pause();
  }
  function pageshow(event: Event) {
    if ((event as PageTransitionEvent).persisted) void restore();
  }
  function storage(event: Event) {
    const { key } = event as StorageEvent;
    if (!key || key.startsWith("firebase:")) void recheck(true);
  }
  win.addEventListener("pagehide", pagehide);
  win.addEventListener("pageshow", pageshow);
  doc.addEventListener("visibilitychange", visible);
  win.addEventListener("storage", storage);
  /**
   * Run an identity-changing action (sign-out) with private requests held. A successful change is
   * observed as the next identity; a failure confirms the unchanged session, so the mounted tree,
   * its unsaved work and the failure notice survive.
   */
  const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    const pass = revision;
    const release = runtime.hold();
    try {
      return await work();
    } finally {
      await settled(pass, release);
    }
  };
  return {
    pause,
    restore,
    guard,
    dispose() {
      closed = true;
      revision++;
      win.removeEventListener("pagehide", pagehide);
      win.removeEventListener("pageshow", pageshow);
      doc.removeEventListener("visibilitychange", visible);
      win.removeEventListener("storage", storage);
    },
  };
}

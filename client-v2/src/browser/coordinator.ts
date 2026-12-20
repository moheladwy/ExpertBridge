import { bootstrap, reconcile } from "./bootstrap";
import { SessionOwner, type Principal, type Session } from "./session";
import { projectStore, type Transport } from "./project-store";
export type Identity = Principal & { metadata: { lastSignInTime?: string } };
export type Access =
  | {
      kind:
        "checking" | "guest" | "conflict" | "unavailable" | "denied" | "reauth";
    }
  | { kind: "verify"; email: string }
  | { kind: "onboarding"; session: Session; profileId: string; origin: string }
  | {
      kind: "ready";
      session: Session;
      profileId: string;
      projects: ReturnType<typeof projectStore>;
      origin: string;
    };

export function coordinator(
  origin: string,
  publish: (state: Access) => void,
  send: Transport = fetch,
) {
  const owner = new SessionOwner();
  let disposed = false,
    paused = false;
  let last: Identity | null | undefined;
  let marker = "";
  function clear() {
    last = undefined;
    owner.clear();
  }
  async function observe(user: Identity | null) {
    if (disposed || paused) return;
    const fingerprint = user
      ? JSON.stringify([
          user.uid,
          user.email,
          user.emailVerified,
          user.metadata.lastSignInTime,
          user.displayName ?? null,
        ])
      : "";
    if (last === user && marker === fingerprint) return;
    clear();
    last = user;
    marker = fingerprint;
    if (!user) {
      publish({ kind: "guest" });
      return;
    }
    const session = owner.begin(user);
    publish({ kind: "checking" });
    try {
      const account = await bootstrap(session, origin, { send });
      session.assertCurrent();
      if (account.kind === "ready" || account.kind === "onboarding")
        void reconcile(user, origin, send);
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
        publish({ kind: "verify", email: session.email ?? "" });
      else publish({ kind: account.kind });
    } catch {
      if (!session.signal.aborted) publish({ kind: "unavailable" });
    }
  }
  return {
    observe,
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
    dispose() {
      disposed = true;
      clear();
    },
  };
}

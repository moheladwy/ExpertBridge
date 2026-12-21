/** Structural subset of a Firebase User. Never place this object in Redux or server props. */
export interface Principal {
  readonly uid: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly displayName?: string | null;
  readonly photoURL?: string | null;
  /** Firebase sign-in metadata; a fresh sign-in at the same UID changes `lastSignInTime`. */
  readonly metadata?: { readonly lastSignInTime?: string };
  getIdToken(forceRefresh?: boolean): Promise<string>;
}
export class ExpiredSession extends Error {
  constructor() {
    super("Session replaced");
  }
}

/** Construct once per mounted browser tree. A new login is not a token rotation. */
export class SessionOwner {
  #generation = 0;
  #controller?: AbortController;
  clear() {
    const previous = this.#controller;
    this.#controller = undefined;
    previous?.abort();
  }
  begin(user: Principal) {
    this.clear();
    const controller = new AbortController();
    this.#controller = controller;
    const { uid, email, emailVerified } = user;
    const displayName = user.displayName ?? null;
    const photoURL = user.photoURL ?? null;
    const key = JSON.stringify([uid, ++this.#generation]);
    // One login across generations (a BFCache restore or a lock keeps it; a fresh sign-in at
    // the same UID does not): what private in-memory work is scoped to, never the UID alone.
    const login = JSON.stringify([uid, user.metadata?.lastSignInTime ?? null]);
    const assertCurrent = () => {
      if (
        controller.signal.aborted ||
        this.#controller !== controller ||
        user.uid !== uid
      )
        throw new ExpiredSession();
    };
    let refreshing: Promise<string> | undefined;
    async function token(force = false) {
      assertCurrent();
      const request = refreshing ?? user.getIdToken(force);
      if (force) refreshing = request;
      try {
        const value = await request;
        assertCurrent();
        if (!value) throw new Error("Missing credential");
        return value;
      } catch (error) {
        assertCurrent();
        throw error;
      } finally {
        if (refreshing === request) refreshing = undefined;
      }
    }
    return Object.freeze({
      uid,
      key,
      login,
      email,
      emailVerified,
      displayName,
      photoURL,
      signal: controller.signal,
      assertCurrent,
      token,
    });
  }
}
export type Session = ReturnType<SessionOwner["begin"]>;

type Owned = { assertCurrent(): void };
/** Whether `session` still owns this tree; a check for after an await. */
export function isCurrent(session: Owned) {
  try {
    session.assertCurrent();
    return true;
  } catch {
    return false;
  }
}
/**
 * Settle one step of a session's work (a response body, a lazily loaded module, a write).
 * Whether it resolves or rejects, its outcome is returned only while that session is still
 * current; otherwise ExpiredSession, so no later side effect (a cache write, navigation or
 * draft cleanup) runs for a viewer who has gone, including a fresh login at the same UID.
 */
export async function owned<T>(
  session: Owned,
  work: PromiseLike<T> | T,
): Promise<T> {
  let value: T;
  try {
    value = await work;
  } catch (error) {
    session.assertCurrent();
    throw error;
  }
  session.assertCurrent();
  return value;
}

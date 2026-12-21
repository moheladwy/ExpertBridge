/** Structural subset of a Firebase User. Never place this object in Redux or server props. */
export interface Principal {
  readonly uid: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  readonly displayName?: string | null;
  readonly photoURL?: string | null;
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

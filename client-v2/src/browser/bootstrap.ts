import { isCurrent, type Principal, type Session } from "./session";
import { trustedOrigin } from "../contracts/origin";
import { providerNames } from "../contracts/account-form";
import { providerPhoto } from "./provider-photo";
import { accountState, notProvisionedStatus } from "./api";
/**
 * What an identity write (PUT /api/users) achieved: `done` only on a 2xx; `refused` for a final
 * 4xx; `uncertain` for outages, throttling, an expired token or a lost reply.
 */
export type Binding = "done" | "refused" | "uncertain";
export function bindingOutcome(status: number): Binding {
  if (status >= 200 && status < 300) return "done";
  return [401, 408, 429].includes(status) || status >= 500
    ? "uncertain"
    : "refused";
}
export type Account =
  | {
      kind: "ready" | "onboarding";
      profileId: string;
      /** Set when this bootstrap already wrote the identity (unprovisioned-session recovery). */
      bound?: Binding;
    }
  | { kind: "verify" | "conflict" | "unavailable" | "denied" | "reauth" };
type Options = {
  send?: (req: Request) => Promise<Response>;
  provisionNew?: boolean;
};

/** No feature requests before an authenticated profile has been resolved. */
export async function bootstrap(
  session: Session,
  apiOrigin: string,
  { send = fetch, provisionNew = false }: Options = {},
): Promise<Account> {
  const origin = trustedOrigin(apiOrigin);
  session.assertCurrent();
  const { email, uid, emailVerified } = session;
  if (!email || !uid) return { kind: "conflict" };
  async function request(provision: boolean) {
    const bearer = await session.token();
    session.assertCurrent();
    const headers = new Headers({
      Authorization: `Bearer ${bearer}`,
      Accept: "application/json",
    });
    if (provision) headers.set("Content-Type", "application/json");
    const response = await send(
      new Request(origin + (provision ? "/api/users" : "/api/profiles"), {
        method: provision ? "PUT" : "GET",
        headers,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(10000)]),
        body: provision
          ? JSON.stringify({
              email,
              providerId: uid,
              ...providerNames(session.displayName),
              ...providerPhoto(session),
            })
          : undefined,
      }),
    );
    session.assertCurrent();
    // The profile read reports an unprovisioned session as a coded 409 (#476); see `accountState`.
    return provision ? response : accountState(response);
  }
  try {
    if (!emailVerified) {
      if (provisionNew && !(await request(true)).ok)
        return { kind: "conflict" };
      session.assertCurrent();
      return { kind: "verify" };
    }
    let result = await request(false);
    session.assertCurrent();
    // The identity write made here, if any. It carries everything the later identity sync
    // would send, so that sync never repeats it in this session.
    let bound: Binding | undefined;
    if (result.status === notProvisionedStatus) {
      // A write can succeed even when its reply is lost. Never replay it here.
      bound = "uncertain";
      try {
        const binding = await request(true);
        session.assertCurrent();
        if (binding.status === 401) return { kind: "reauth" };
        if (binding.status === 403) return { kind: "denied" };
        bound = bindingOutcome(binding.status);
      } catch {
        session.assertCurrent();
      }
      result = await request(false);
      session.assertCurrent();
    }
    if (result.status === notProvisionedStatus || result.status === 409)
      return { kind: "conflict" };
    if (result.status === 401) return { kind: "reauth" };
    if (result.status === 403) return { kind: "denied" };
    if (!result.ok) return { kind: "unavailable" };
    const data = await result.json();
    session.assertCurrent();
    if (data?.isBanned === true) return { kind: "denied" };
    if (
      data?.email !== email ||
      typeof data?.id !== "string" ||
      !data.id.trim() ||
      data.isBanned !== false ||
      typeof data.isOnboarded !== "boolean"
    )
      return { kind: "conflict" };
    return {
      kind: data.isOnboarded ? "ready" : "onboarding",
      profileId: data.id,
      ...(bound && { bound }),
    };
  } catch {
    session.assertCurrent();
    return { kind: "unavailable" };
  }
}
type Send = (req: Request) => Promise<Response>;
type Fence = { send?: Send; signal?: AbortSignal; live?: () => boolean };
/** The identity this work belonged to is gone; nothing more may be sent or reported. */
export class Cancelled extends Error {
  constructor() {
    super("Account changed");
  }
}

/**
 * Bind a just-created email account before verification so its names are kept.
 * Separate from bootstrap: a sign-up write is never replayed automatically. Nothing is sent
 * once the identity is gone (logout or another account), even if its token resolves later.
 */
export async function register(
  user: Principal,
  apiOrigin: string,
  names: { firstName: string; lastName: string },
  { send = fetch, signal, live = () => true }: Fence = {},
): Promise<"ok" | "conflict" | "unavailable"> {
  const origin = trustedOrigin(apiOrigin);
  if (!user.email || !user.uid) return "conflict";
  const { email, uid } = user;
  let bearer: string;
  try {
    bearer = await user.getIdToken();
  } catch {
    if (!live()) throw new Cancelled();
    return "unavailable";
  }
  if (!live() || signal?.aborted) throw new Cancelled();
  try {
    const response = await send(
      new Request(origin + "/api/users", {
        method: "PUT",
        headers: {
          Authorization: "Bearer " + bearer,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(10000)])
          : AbortSignal.timeout(10000),
        body: JSON.stringify({
          email,
          providerId: uid,
          firstName: names.firstName.trim(),
          lastName: names.lastName.trim(),
        }),
      }),
    );
    if (!live()) throw new Cancelled();
    if (response.ok) return "ok";
    return response.status >= 500 || response.status === 429
      ? "unavailable"
      : "conflict";
  } catch (error) {
    if (error instanceof Cancelled || !live()) throw new Cancelled();
    return "unavailable";
  }
}

/** What sign-up or resend actually achieved, carried to C26 across navigation; absent = unknown. */
export type Enrollment = {
  binding?: "pending" | "ok" | "conflict" | "unavailable";
  mail?: "pending" | "sent" | "failed";
};
/**
 * Sign-up after Firebase created the identity: names, binding, then the verification mail.
 * Each outcome is reported as it settles so C26 states what really happened; every step stops
 * once the identity is no longer current.
 */
export async function enroll(
  user: Principal,
  apiOrigin: string,
  names: { firstName: string; lastName: string },
  steps: {
    name: () => Promise<unknown>;
    mail: () => Promise<unknown>;
    live: () => boolean;
    note: (update: Partial<Enrollment>) => void;
    send?: Send;
  },
): Promise<Required<Enrollment>> {
  const { live, note } = steps;
  note({ binding: "pending", mail: "pending" });
  // Kept on the identity so a later profile reconciliation can still use the names.
  await steps.name().catch(() => undefined);
  if (!live()) throw new Cancelled();
  const binding = await register(user, apiOrigin, names, {
    send: steps.send,
    live,
  });
  note({ binding });
  let mail: Enrollment["mail"] = "sent";
  try {
    await steps.mail();
  } catch {
    mail = "failed";
  }
  if (!live()) throw new Cancelled();
  note({ mail });
  return { binding, mail };
}

/** Identity writes per UID in one mounted tree; an uncertain result is not recorded. */
export type Ledger = Map<string, "pending" | "done" | "refused">;
/**
 * Refresh the API's copy of the Firebase identity (email verification) once per account per
 * mounted tree, as the legacy client did on every sign-in. Names are omitted so profile edits are
 * never reverted. Success is recorded only on a 2xx; an uncertain result is left for the next
 * session, never replayed here. A replaced session sends nothing after any await.
 */
export async function reconcile(
  session: Session,
  apiOrigin: string,
  send: Send = fetch,
  ledger: Ledger = new Map(),
) {
  const { email, uid, emailVerified } = session;
  if (!email || !uid || !emailVerified || ledger.has(uid)) return;
  ledger.set(uid, "pending");
  let outcome: "done" | "refused" | undefined;
  try {
    const bearer = await session.token();
    session.assertCurrent();
    const response = await send(
      new Request(trustedOrigin(apiOrigin) + "/api/users", {
        method: "PUT",
        headers: {
          Authorization: "Bearer " + bearer,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(10000)]),
        body: JSON.stringify({
          email,
          providerId: uid,
          ...providerPhoto(session),
        }),
      }),
    );
    // Only a 2xx is success. Outages, throttling and an expired token are uncertain and left to
    // a later session; any other refusal is final for this tree and never retried.
    const binding = bindingOutcome(response.status);
    if (binding !== "uncertain") outcome = binding;
  } catch {
    // Unknown outcome: a later session may try again.
  } finally {
    // A reply that arrives after logout or a switch is not this tree's knowledge any more.
    if (!isCurrent(session)) outcome = undefined;
    if (ledger.get(uid) === "pending") {
      if (outcome) ledger.set(uid, outcome);
      else ledger.delete(uid);
    }
  }
}

/** Record an identity write that bootstrap already made, so the sync does not repeat it. */
export function recordBinding(ledger: Ledger, uid: string, binding: Binding) {
  if (binding !== "uncertain") ledger.set(uid, binding);
}

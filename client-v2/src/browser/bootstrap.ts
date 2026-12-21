import type { Session } from "./session";
import { trustedOrigin } from "../contracts/origin";
import { providerNames } from "../contracts/account-form";
import { providerPhoto } from "./provider-photo";
import type { Principal } from "./session";
export type Account =
  | { kind: "ready" | "onboarding"; profileId: string }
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
            })
          : undefined,
      }),
    );
    session.assertCurrent();
    return response;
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
    if (result.status === 419) {
      // A write can succeed even when its reply is lost. Never replay it here.
      try {
        const binding = await request(true);
        session.assertCurrent();
        if (binding.status === 401) return { kind: "reauth" };
        if (binding.status === 403) return { kind: "denied" };
      } catch {
        session.assertCurrent();
      }
      result = await request(false);
      session.assertCurrent();
    }
    if (result.status === 419 || result.status === 409)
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
    };
  } catch {
    session.assertCurrent();
    return { kind: "unavailable" };
  }
}
/**
 * Bind a just-created email account before verification so its names are kept.
 * Separate from bootstrap: a sign-up write is never replayed automatically.
 */
export async function register(
  user: Principal,
  apiOrigin: string,
  names: { firstName: string; lastName: string },
  send: (req: Request) => Promise<Response> = fetch,
): Promise<"ok" | "conflict" | "unavailable"> {
  const origin = trustedOrigin(apiOrigin);
  if (!user.email || !user.uid) return "conflict";
  try {
    const response = await send(
      new Request(origin + "/api/users", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${await user.getIdToken()}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          email: user.email,
          providerId: user.uid,
          firstName: names.firstName.trim(),
          lastName: names.lastName.trim(),
        }),
      }),
    );
    if (response.ok) return "ok";
    return response.status >= 500 || response.status === 429
      ? "unavailable"
      : "conflict";
  } catch {
    return "unavailable";
  }
}
const reconciled = new Set<string>();
/**
 * Refresh the API's copy of the Firebase identity (email verification) once per account per tab,
 * as the legacy client did on every sign-in. Names are omitted so profile edits are never reverted.
 */
export async function reconcile(
  session: Principal & { signal?: AbortSignal },
  apiOrigin: string,
  send: (req: Request) => Promise<Response> = fetch,
) {
  if (
    !session.email ||
    !session.uid ||
    !session.emailVerified ||
    reconciled.has(session.uid)
  )
    return;
  reconciled.add(session.uid);
  try {
    await send(
      new Request(trustedOrigin(apiOrigin) + "/api/users", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${await session.getIdToken()}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          email: session.email,
          providerId: session.uid,
          ...providerPhoto(session),
        }),
      }),
    );
  } catch {
    reconciled.delete(session.uid);
  }
}

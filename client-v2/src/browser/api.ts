import { trustedOrigin } from "../contracts/origin";
import { owned, type Session } from "./session";

export type Send = (req: Request) => Promise<Response>;

// RFC 3986 path characters; the path never carries a query, fragment or traversal.
const apiPrefix = "/api/";
const nonPathCharacter = /[^A-Za-z0-9\-._~%!$&'()*+,;=:@]/;
/**
 * Validate the pathname and the query separately: query data (for example "oak..wood")
 * is opaque and only needs to be a well-formed, fragment-free query string.
 */
export function apiPath(path: string) {
  const mark = path.indexOf("?");
  const pathname = mark === -1 ? path : path.slice(0, mark);
  const query = mark === -1 ? "" : path.slice(mark + 1);
  const segmentOk = (s: string) => {
    try {
      const d = decodeURIComponent(s);
      return d !== "." && d !== ".." && !/[/\\]/.test(d);
    } catch {
      return false;
    }
  };
  return (
    pathname.startsWith(apiPrefix) &&
    pathname
      .slice(apiPrefix.length)
      .split("/")
      .every(
        (segment) =>
          segment.length > 0 &&
          !nonPathCharacter.test(segment) &&
          segmentOk(segment),
      ) &&
    !/[#\s\p{Cc}]/u.test(query)
  );
}

/** Problem `code` of the API's 409 for a valid session that has no provisioned profile yet (#476). */
export const notProvisionedCode = "profile_not_provisioned";
/**
 * The client's one status for "signed in, but the profile is not provisioned yet". The API used
 * to answer 419 for this state and now answers 409 with {@link notProvisionedCode}; both reach
 * the rest of the client as this status, so recovery keeps a single path.
 */
export const notProvisionedStatus = 419;
/** Maps the API's coded 409 to {@link notProvisionedStatus}; every other response is unchanged. */
export async function accountState(response: Response): Promise<Response> {
  if (response.status !== 409) return response;
  let code: unknown;
  try {
    const problem: unknown = await response.clone().json();
    code =
      problem && typeof problem === "object"
        ? (problem as { code?: unknown }).code
        : undefined;
  } catch {
    return response;
  }
  return code === notProvisionedCode
    ? new Response(null, {
        status: notProvisionedStatus,
        headers: response.headers,
      })
    : response;
}

/**
 * One request path for every browser API call: bearer only when a session exists,
 * no cookies, no redirects, bounded time, and the session must still own the result.
 */
export async function apiRequest(
  session: Session | null,
  apiOrigin: string,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  {
    body,
    send = fetch,
    signal,
  }: { body?: unknown; send?: Send; signal?: AbortSignal } = {},
) {
  if (!apiPath(path)) throw Error("Unexpected API path");
  const headers = new Headers({ Accept: "application/json" });
  if (session) {
    const bearer = await session.token();
    session.assertCurrent();
    headers.set("Authorization", `Bearer ${bearer}`);
  }
  if (body !== undefined) headers.set("Content-Type", "application/json");
  const signals = [AbortSignal.timeout(15000)];
  if (session) signals.push(session.signal);
  if (signal) signals.push(signal);
  const response = await accountState(
    await send(
      new Request(trustedOrigin(apiOrigin) + path, {
        method,
        headers,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.any(signals),
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    ),
  );
  if (!session) return response;
  session.assertCurrent();
  return fenceBody(response, session);
}

const bodyReads = [
  "json",
  "text",
  "arrayBuffer",
  "blob",
  "formData",
  "bytes",
] as const;
/**
 * The body arrives after the headers. It belongs to the session only if that session is still
 * current once the body has been read, so a late body never reaches the next account.
 */
function fenceBody(response: Response, session: Session): Response {
  // Read only these built-in names. Some runtimes omit `bytes`, and the methods need
  // the original response as their receiver even after we replace them on that instance.
  for (const name of bodyReads) {
    const read: unknown = Reflect.get(response, name);
    if (typeof read !== "function") continue;
    const bound = (read as (this: Response) => Promise<unknown>).bind(response);
    Object.defineProperty(response, name, {
      configurable: true,
      value: () => owned(session, bound()),
    });
  }
  const clone: unknown = Reflect.get(response, "clone");
  if (typeof clone === "function") {
    const bound = (clone as (this: Response) => Response).bind(response);
    Object.defineProperty(response, "clone", {
      configurable: true,
      value: () => fenceBody(bound(), session),
    });
  }
  return response;
}

export type Failure =
  | "reauth"
  | "denied"
  | "missing"
  | "invalid"
  | "conflict"
  | "limited"
  | "unavailable";
export function failure(status: number): Failure {
  // 419 is the client's status for an unprovisioned session (see `accountState`).
  if (status === 401 || status === notProvisionedStatus) return "reauth";
  if (status === 403) return "denied";
  if (status === 404 || status === 410) return "missing";
  if (status === 400 || status === 422) return "invalid";
  if (status === 409 || status === 412) return "conflict";
  if (status === 429) return "limited";
  return "unavailable";
}
export const failureCopy: Record<Failure, string> = {
  reauth: "Your session has expired. Sign in again.",
  denied: "You don’t have permission to do that.",
  missing: "This item no longer exists.",
  invalid: "Check the highlighted details and try again.",
  conflict: "This changed somewhere else. Reload and try again.",
  limited: "Too many requests. Wait a moment and try again.",
  unavailable: "We could not reach ExpertBridge. Try again.",
};
export class ApiFailure extends Error {
  constructor(readonly kind: Failure) {
    super(kind);
  }
}
export function requireOk(response: Response) {
  if (!response.ok) throw new ApiFailure(failure(response.status));
}
export async function json(response: Response) {
  requireOk(response);
  return response.json() as Promise<unknown>;
}

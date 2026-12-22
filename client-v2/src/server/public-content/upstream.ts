import "server-only";
import { trustedOrigin } from "@/contracts/origin";
import { entityId } from "@/contracts/entity";
import { retryAfter } from "@/contracts/public-status";

/**
 * Every anonymous server-side API read is one of these fixed resources. The origin comes from
 * validated deployment configuration and ids must be entity GUIDs, so no request target is ever
 * derived from caller-supplied text.
 */
export type Resource =
  | {
      kind: "post" | "post-comments" | "job" | "job-comments" | "profile";
      id: string;
    }
  | { kind: "post-feed" | "job-feed" };

export function resourceUrl(resource: Resource): URL {
  const base = new URL(trustedOrigin(process.env.SERVER_API_URL));
  if (!("id" in resource))
    return new URL(
      resource.kind === "post-feed"
        ? "/api/posts/feed"
        : "/api/jobpostings/feed",
      base,
    );
  if (!entityId(resource.id)) throw new TypeError("Invalid resource id");
  const id = encodeURIComponent(resource.id);
  switch (resource.kind) {
    case "post":
      return new URL(`/api/posts/${id}`, base);
    case "post-comments":
      return new URL(`/api/posts/${id}/comments`, base);
    case "job":
      return new URL(`/api/jobpostings/${id}`, base);
    case "job-comments":
      return new URL(`/api/jobPostings/${id}/comments`, base);
    case "profile":
      return new URL(`/api/profiles/${id}`, base);
  }
}

export type Outcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "missing" }
  | { kind: "denied" }
  | { kind: "limited"; retryAfter?: string }
  | { kind: "offline"; retryAfter?: string }
  | { kind: "invalid" };

const feedBody = JSON.stringify({ pageSize: 6, page: 1 });

function request(resource: Resource): RequestInit {
  const feed = resource.kind === "post-feed" || resource.kind === "job-feed";
  return {
    method: feed ? "POST" : "GET",
    cache: "no-store",
    credentials: "omit",
    headers: feed
      ? { Accept: "application/json", "Content-Type": "application/json" }
      : { Accept: "application/json" },
    body: feed ? feedBody : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(feed ? 4000 : 6000),
  };
}

const failed =
  <T>(kind: "offline" | "invalid") =>
  (error: unknown): Outcome<T> => {
    void error;
    return { kind };
  };

function classify<T>(
  res: Response,
  project: (input: unknown) => T,
): Promise<Outcome<T>> | Outcome<T> {
  if (res.status === 404) return { kind: "missing" };
  if (res.status === 401 || res.status === 403) return { kind: "denied" };
  // Retry-After is kept only for the statuses that define it (429, 503), for the proxy's answer.
  const after = retryAfter(res.headers.get("retry-after")) ?? undefined;
  if (res.status === 429) return { kind: "limited", retryAfter: after };
  if (res.status === 503) return { kind: "offline", retryAfter: after };
  if (!res.ok) return { kind: "offline" };
  return res
    .json()
    .then((data: unknown): Outcome<T> => ({ kind: "ok", value: project(data) }))
    .catch(failed<T>("invalid"));
}

/** One anonymous read with wire-status mapping; network and timeout failures read as offline. */
export const readResource = <T>(
  resource: Resource,
  project: (input: unknown) => T,
): Promise<Outcome<T>> =>
  Promise.resolve()
    .then(() => {
      // The target is one of the fixed API resources above, never caller-supplied text.
      const target = resourceUrl(resource);
      const init = request(resource);
      return fetch(target, init);
    })
    .then((res) => classify(res, project), failed<T>("offline"));

/** Digest prefix carried by an unavailable public document to its route error boundary. */
export const unavailableDigest = "EB_PUBLIC_UNAVAILABLE";
export type Unavailable = "limited" | "offline" | "invalid";

export function unavailableKind(digest: unknown): Unavailable | null {
  if (typeof digest !== "string") return null;
  const [prefix, kind] = digest.split(";");
  return prefix === unavailableDigest &&
    (kind === "limited" || kind === "offline" || kind === "invalid")
    ? kind
    : null;
}

const status = {
  limited: {
    title: "Too many requests",
    body: "Too many requests. Wait a moment and try again.",
  },
  offline: {
    title: "Temporarily unavailable",
    body: "This page is temporarily unavailable.",
  },
  invalid: {
    title: "Temporarily unavailable",
    body: "We couldn’t read this page.",
  },
};
export function statusCopy(kind: Unavailable) {
  switch (kind) {
    case "limited":
      return status.limited;
    case "offline":
      return status.offline;
    case "invalid":
      return status.invalid;
  }
}

/**
 * The status a public document read answers at the response boundary (#413 J23): throttled 429,
 * unreachable or failing API 503, unreadable answer 502. Ok, missing and denied are left to the
 * render (200, 404, 403).
 */
export function temporaryStatus(kind: string): 429 | 502 | 503 | null {
  if (kind === "limited") return 429;
  if (kind === "offline") return 503;
  if (kind === "invalid") return 502;
  return null;
}

const httpDate =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * An upstream Retry-After worth passing on: delay-seconds up to a day, or an IMF-fixdate HTTP date
 * no more than a day ahead (re-serialized). Anything else is dropped rather than forwarded.
 */
export function retryAfter(value: string | null, now = Date.now()) {
  const v = value?.trim() ?? "";
  if (/^\d{1,6}$/.test(v))
    return Number(v) <= 86_400 ? String(Number(v)) : null;
  const at = httpDate.test(v) ? Date.parse(v) : NaN;
  if (Number.isNaN(at) || at - now > 86_400_000) return null;
  return new Date(at).toUTCString();
}

const documentRoutes = {
  posts: "post",
  feed: "post",
  job: "job",
  jobs: "job",
  profile: "profile",
} as const;

/** The public post, job or profile document a canonical path names, or null. */
export function publicDocument(pathname: string) {
  const segments = pathname.split("/");
  const [, segment, id] = segments;
  const extra = segments.at(3);
  const kind = Object.hasOwn(documentRoutes, segment)
    ? documentRoutes[segment as keyof typeof documentRoutes]
    : null;
  return kind && id && extra === undefined ? { kind, id } : null;
}

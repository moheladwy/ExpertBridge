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

export const unavailableCopy: Record<Unavailable, string> = {
  limited: "Too many requests. Wait a moment and try again.",
  offline: "This page is temporarily unavailable.",
  invalid: "We couldn’t read this page.",
};

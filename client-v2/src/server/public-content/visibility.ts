import "server-only";
import { randomUUID } from "node:crypto";
import { forbidden, notFound } from "next/navigation";
import { unavailableDigest, type Unavailable } from "@/contracts/public-status";

/**
 * One-time token for a document the server just proved visible. The browser shows the first
 * mount of a token; a restored payload carrying a used token is re-proven (features/visibility).
 */
export function documentToken() {
  return randomUUID();
}

/**
 * Settle a public document before anything streams, so the HTTP status matches the outcome:
 * missing or hidden → 404, denied → 403, throttled, unreachable or unreadable → 500 with the
 * route's "unavailable" view. Next.js can only send 401/403/404 from a render; any other
 * failure thrown before the first byte is a 500. No branch renders content or its metadata.
 */
export function requireVisible<T extends { kind: string }>(
  model: T,
): Extract<T, { kind: "ok" }> {
  switch (model.kind) {
    case "ok":
      return model as Extract<T, { kind: "ok" }>;
    case "missing":
      return notFound();
    case "denied":
      return forbidden();
    default: {
      const kind: Unavailable =
        model.kind === "limited" || model.kind === "invalid"
          ? model.kind
          : "offline";
      throw Object.assign(new Error("Public document unavailable"), {
        digest: `${unavailableDigest};${kind}`,
      });
    }
  }
}

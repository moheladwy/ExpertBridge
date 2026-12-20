/**
 * `returnTo` is untrusted input. Only normalized internal destinations that are
 * real member surfaces are accepted; auth routes are excluded to avoid loops.
 */
const allowed =
  /^\/(?:home|offers|notifications|onboarding|AboutUs|privacy-policy|(?:posts|feed|jobs|job|job-postings|profile|search|my-jobs)(?:\/[A-Za-z0-9_-]{1,80}){0,2})$/;
const base = "https://return-to.invalid";

export const defaultReturn = "/home";

export function safeReturn(
  value: string | null | undefined,
  fallback: string = defaultReturn,
): string {
  if (typeof value !== "string" || value.length > 600) return fallback;
  // Reject protocol-relative, backslash and control-character tricks before URL parsing normalizes them.
  if (
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /[\\\p{Cc}]/u.test(value)
  )
    return fallback;
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return fallback;
  }
  if (url.origin !== base || url.username || url.password) return fallback;
  const path =
    url.pathname.length > 1 ? url.pathname.replace(/\/$/, "") : url.pathname;
  if (path === "/" || !allowed.test(path)) return fallback;
  return path + url.search + url.hash;
}

/** Build an auth-route link that carries a validated destination. */
export function withReturn(
  route: "/login" | "/signup" | "/verify-email" | "/onboarding",
  target: string | null | undefined,
) {
  const next = safeReturn(target, "");
  return next && next !== defaultReturn
    ? `${route}?returnTo=${encodeURIComponent(next)}`
    : route;
}

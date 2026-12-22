/**
 * Route ledger shared by the proxy (legacy case-insensitive links) and `returnTo` validation.
 * Literal segments match in any letter case and are canonicalized; `:id` segments keep their
 * exact spelling, because IDs are data, not route names.
 */
const id = ":id";
export const routeLedger: readonly (readonly string[])[] = [
  ["AboutUs"],
  ["privacy-policy"],
  ["login"],
  ["signup"],
  ["verify-email"],
  ["onboarding"],
  ["home"],
  ["jobs"],
  ["jobs", id],
  ["job", id],
  ["job", id, "applications"],
  ["job-postings", "create"],
  ["job-postings", id, "edit"],
  ["my-jobs"],
  ["my-jobs", id],
  ["notifications"],
  ["offers"],
  ["posts", "create"],
  ["posts", id],
  ["posts", id, "edit"],
  ["feed", id],
  ["profile"],
  ["profile", id],
  ["search", "jobs"],
  ["search", "p"],
  ["search", "u"],
];
// Auth steps carry `returnTo` themselves; returning to them would loop.
const authRoutes = new Set(["login", "signup", "verify-email"]);

/** Match a path against the ledger; literals win over IDs. Null when no route fits. */
function match(path: string, param: (segment: string) => boolean) {
  const segments = path.split("/").slice(1);
  if (segments.some((segment) => !segment)) return null;
  let best: { route: readonly string[]; literals: number } | null = null;
  for (const route of routeLedger) {
    if (route.length !== segments.length) continue;
    let literals = 0;
    const fits = route.every((part, i) => {
      const segment = segments.at(i);
      if (segment === undefined) return false;
      if (part === id) return param(segment);
      literals++;
      return part.toLowerCase() === segment.toLowerCase();
    });
    if (fits && (!best || literals > best.literals)) best = { route, literals };
  }
  if (!best) return null;
  const { route } = best;
  return {
    route,
    path:
      "/" +
      segments
        .map((segment, i) => {
          const part = route.at(i);
          return part === undefined || part === id ? segment : part;
        })
        .join("/"),
  };
}

/** Pages that only a signed-in member can see, based on the current pathname. */
export function privateRoute(path: string) {
  if (!path.startsWith("/")) return false;
  const segments = path.split("/");
  const [, page] = segments;
  const item = segments.at(2);
  const action = segments.at(3);
  const extra = segments.at(4);
  switch (page) {
    case "profile":
    case "offers":
    case "notifications":
    case "onboarding":
      return item === undefined;
    case "my-jobs":
      return item === undefined || (item !== "" && action === undefined);
    case "posts":
      return (
        (item === "create" && action === undefined) ||
        (!!item && action === "edit" && extra === undefined)
      );
    case "job":
      return !!item && action === "applications" && extra === undefined;
    case "job-postings": {
      const rest = path.slice("/job-postings/".length);
      return rest.length > 0 && !/[\n\r\u2028\u2029]/.test(rest);
    }
    default:
      return false;
  }
}

/**
 * The canonical spelling of a known route, or null when the path is unknown or already
 * canonical. Used by the proxy: `/HOME` → `/home`, `/My-Jobs/AbC` → `/my-jobs/AbC`.
 */
export function canonicalPath(pathname: string) {
  const path =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  const found = match(path, (segment) => segment.length > 0);
  return found && found.path !== pathname ? found.path : null;
}

const base = "https://return-to.invalid";
const routeId = /^[A-Za-z0-9_-]{1,80}$/;

export const defaultReturn = "/home";

/**
 * `returnTo` is untrusted input. Only normalized internal destinations that are real member
 * surfaces in the ledger are accepted (in canonical spelling, with their query and fragment);
 * auth routes are excluded to avoid loops.
 */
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
  const found = match(path, (segment) => routeId.test(segment));
  if (!found || (found.route.length === 1 && authRoutes.has(found.route[0])))
    return fallback;
  return found.path + url.search + url.hash;
}

const documentOf = (destination: string) => destination.split(/[?#]/)[0];
const withoutFragment = (destination: string) => destination.split("#")[0];

/**
 * Where an action on the current document returns after sign-in: the validated current address
 * (path, query and fragment) when it is this document, `self` otherwise (a different, stale or
 * unreadable address). Only an intentional target `fragment` (the form or comment the action is
 * about) replaces the current fragment; everything else about the page is kept. "" when `self`
 * itself is not a valid destination.
 */
export function returnHere(
  current: string | null | undefined,
  self: string,
  fragment?: `#${string}`,
) {
  const own = safeReturn(self, "");
  if (!own) return "";
  const here = safeReturn(current, "");
  const base = here && documentOf(here) === documentOf(own) ? here : own;
  if (!fragment) return base;
  return safeReturn(withoutFragment(base) + fragment, withoutFragment(base));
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

/**
 * Search indexing policy. Public indexing is owner-approval-gated (docs/RELEASE.md §2): until it is
 * approved every route, including staging and private routes, is `noindex`. Routes whose page
 * metadata allows link following are listed here so the `X-Robots-Tag` header always says the
 * same thing as the page's robots meta tag.
 */
export const followedRoutes = [
  "/login",
  "/signup",
  "/verify-email",
  "/search/:path*",
] as const;

export function robotsValue(follow: boolean) {
  return follow ? "noindex, follow" : "noindex, nofollow";
}

/** next.config.ts `headers()` rules: later rules override earlier ones for the same key. */
export function robotsHeaders() {
  return [
    {
      source: "/:path*",
      headers: [{ key: "X-Robots-Tag", value: robotsValue(false) }],
    },
    ...followedRoutes.map((source) => ({
      source,
      headers: [{ key: "X-Robots-Tag", value: robotsValue(true) }],
    })),
  ];
}

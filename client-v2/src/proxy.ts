import { NextResponse, type NextRequest } from "next/server";

// The legacy router matched paths case-insensitively. Other spellings of these
// static routes redirect once to the canonical path; the canonical path passes through.
const canonical = [
  "/AboutUs",
  "/privacy-policy",
  "/login",
  "/signup",
  "/verify-email",
  "/onboarding",
];
const byLower = new Map(canonical.map((path) => [path.toLowerCase(), path]));

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const target = byLower.get(pathname.toLowerCase());
  if (!target || target === pathname) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = target;
  url.search = search;
  return NextResponse.redirect(url, 307);
}

// Matchers are case-sensitive and must be literals, so each spelling class is written out.
export const config = {
  matcher: [
    "/:path([aA][bB][oO][uU][tT][uU][sS])",
    "/:path([pP][rR][iI][vV][aA][cC][yY]-[pP][oO][lL][iI][cC][yY])",
    "/:path([lL][oO][gG][iI][nN])",
    "/:path([sS][iI][gG][nN][uU][pP])",
    "/:path([vV][eE][rR][iI][fF][yY]-[eE][mM][aA][iI][lL])",
    "/:path([oO][nN][bB][oO][aA][rR][dD][iI][nN][gG])",
  ],
};

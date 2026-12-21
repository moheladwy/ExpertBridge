import { NextResponse, type NextRequest } from "next/server";
import { canonicalPath } from "./contracts/return-to";
import { publicDocument } from "./contracts/public-status";

// The legacy router matched every route case-insensitively. Other spellings of a known route
// redirect once to its canonical path with IDs, query and (client-kept) fragment unchanged;
// canonical and unknown paths pass through (unknown paths still 404).
export async function proxy(request: NextRequest) {
  const target = canonicalPath(request.nextUrl.pathname);
  // Public documents settle throttled/unavailable reads as 429/503 here (#413 J23).
  if (!target && publicDocument(request.nextUrl.pathname)) {
    const { documentStatus } =
      await import("./server/public-content/document-status");
    return (await documentStatus(request)) ?? NextResponse.next();
  }
  if (!target) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = target;
  return NextResponse.redirect(url, 307);
}

// Page routes only: build output, the Span theme script and other files with an extension skip it.
export const config = {
  matcher: ["/((?!_next/|span/|[^/]*\\.[^/]*$).*)"],
};

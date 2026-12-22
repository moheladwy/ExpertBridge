import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { entityId } from "@/contracts/entity";
import {
  publicDocument,
  statusCopy,
  temporaryStatus,
  type Unavailable,
} from "@/contracts/public-status";
import { robotsValue } from "@/contracts/robots";
import { readDiscussion } from "./discussion";
import { readJobListing } from "./job";
import { readPublicProfile } from "./profile";
import { handOff, handoffHeader } from "./handoff";

const escapedCharacters = new Map([
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
]);
const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => escapedCharacters.get(c) ?? c);

function readDocument(kind: "post" | "job" | "profile", id: string) {
  switch (kind) {
    case "post":
      return readDiscussion(id);
    case "job":
      return readJobListing(id);
    case "profile":
      return readPublicProfile(id);
  }
}

/** A complete, self-contained document for a status Next.js cannot send from a render. */
function statusDocument(path: string, kind: Unavailable) {
  const { title, body } = statusCopy(kind);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="${robotsValue(false)}"><title>${title} · ExpertBridge</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;padding:3rem 1.25rem;color:#1d1b18;background:#faf8f5}main{max-width:36rem;margin:0 auto}a{color:inherit;margin-inline-end:1.25rem}@media (prefers-color-scheme:dark){body{color:#f2eee8;background:#171512}}</style></head><body><main><p>ExpertBridge</p><h1>${title}</h1><p>${body}</p><p><a href="${escape(path)}">Try again</a><a href="/home">Go to the community</a></p></main></body></html>`;
}

/**
 * Public post, job and profile documents read their visibility here first (#413 J23). A throttled
 * read answers 429 with the API's Retry-After, an unreachable or failing API 503 and an unreadable
 * answer 502, at the response boundary, because a render can only send 401, 403 or 404. Ok,
 * missing and denied outcomes continue to the render, which reuses this read (./handoff) for its
 * 200, 404 or 403. Returns null when the request is not a public document read.
 */
export async function documentStatus(
  request: NextRequest,
): Promise<NextResponse | null> {
  const document = publicDocument(request.nextUrl.pathname);
  if (!document || !entityId(document.id)) return null;
  // Without the runtime API setting here (a host that runs the proxy elsewhere), the render
  // decides alone; its own read and status handling are unchanged.
  if (!process.env.SERVER_API_URL) return null;
  const { kind, id } = document;
  const forwarded = new Headers(request.headers);
  forwarded.delete(handoffHeader);
  const prefetch =
    request.headers.has("next-router-prefetch") ||
    request.headers.get("purpose") === "prefetch";
  if (!["GET", "HEAD"].includes(request.method) || prefetch)
    return NextResponse.next({ request: { headers: forwarded } });
  const outcome = await readDocument(kind, id);
  const status = temporaryStatus(outcome.kind);
  if (!status) {
    forwarded.set(handoffHeader, handOff(kind, id, outcome));
    return NextResponse.next({ request: { headers: forwarded } });
  }
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Robots-Tag": robotsValue(false),
  });
  if ("retryAfter" in outcome && outcome.retryAfter)
    headers.set("Retry-After", outcome.retryAfter);
  return new NextResponse(
    statusDocument(request.nextUrl.pathname, outcome.kind as Unavailable),
    { status, headers },
  );
}

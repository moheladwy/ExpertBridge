import { entityId } from "./entity";
import { formatMoney } from "./job";

export type RelatedKind =
  | "similar-posts"
  | "similar-jobs"
  | "suggested-posts"
  | "suggested-jobs"
  | "suggested-experts"
  | "top-experts";
export type RelatedItem = {
  id: string;
  href: string;
  title: string;
  /** Author for posts and jobs; job title for experts. */
  by: string;
  createdAt: string | null;
  /** Similarity as a whole percentage, from the API's cosine distance. */
  match: number | null;
  /** Area and budget for jobs; empty otherwise. */
  meta: string;
  reputation: number | null;
};

const str = (v: unknown, max = 160) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";
const date = (v: unknown) =>
  typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null;
/** RelevanceScore is a cosine distance (0 = identical); legacy showed (1 - d) as "% match". */
function match(v: unknown) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 2)
    return null;
  return Math.max(0, Math.min(100, Math.round((1 - v) * 100)));
}

export function relatedPath(kind: RelatedKind, id?: string) {
  const limit = "?limit=5";
  if (
    (kind === "similar-posts" || kind === "similar-jobs") &&
    (!id || !entityId(id))
  )
    return null;
  switch (kind) {
    case "similar-posts":
      return `/api/posts/${id}/similar${limit}`;
    case "similar-jobs":
      return `/api/jobpostings/${id}/similar${limit}`;
    case "suggested-posts":
      return `/api/posts/suggested${limit}`;
    case "suggested-jobs":
      return `/api/jobpostings/suggested${limit}`;
    case "suggested-experts":
      return `/api/profiles/suggested${limit}`;
    case "top-experts":
      return `/api/profiles/top-reputation${limit}`;
  }
}

/** Projects any of the six related lists to safe internal links; contact data never survives. */
export function projectRelated(
  kind: RelatedKind,
  value: unknown,
  exclude?: string,
): RelatedItem[] {
  if (!Array.isArray(value)) throw Error("Invalid list");
  const similar = kind === "similar-posts" || kind === "similar-jobs";
  const out: RelatedItem[] = [];
  for (const v of value) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    if (kind === "similar-posts" || kind === "suggested-posts") {
      const id = str(r.postId);
      if (!entityId(id) || id === exclude || !str(r.title)) continue;
      out.push({
        id,
        href: "/posts/" + id,
        title: str(r.title, 200),
        by: str(r.authorName, 80),
        createdAt: date(r.createdAt),
        match: similar ? match(r.relevanceScore) : null,
        meta: "",
        reputation: null,
      });
    } else if (kind === "similar-jobs" || kind === "suggested-jobs") {
      const id = str(r.jobPostingId);
      if (!entityId(id) || id === exclude || !str(r.title)) continue;
      const budget =
        typeof r.budget === "number" &&
        Number.isFinite(r.budget) &&
        r.budget >= 0
          ? // The one budget display of every job surface (#413 L8).
            formatMoney(r.budget)
          : "";
      out.push({
        id,
        href: "/job/" + id,
        title: str(r.title, 200),
        by: str(r.authorName, 80),
        createdAt: date(r.createdAt),
        match: similar ? match(r.relevanceScore) : null,
        meta: [str(r.area, 80), budget].filter(Boolean).join(" · "),
        reputation: null,
      });
    } else {
      const id = str(r.id);
      if (!entityId(id) || id === exclude) continue;
      // Legacy treated a missing score as zero and hid negative reputation.
      const reputation =
        typeof r.reputation === "number" && Number.isFinite(r.reputation)
          ? Math.trunc(r.reputation)
          : 0;
      if (reputation < 0) continue;
      out.push({
        id,
        href: "/profile/" + id,
        title:
          [str(r.firstName, 80), str(r.lastName, 80)]
            .filter(Boolean)
            .join(" ") || "Community member",
        by: str(r.jobTitle, 80),
        createdAt: null,
        match: null,
        meta: "",
        reputation,
      });
    }
  }
  if (kind === "suggested-experts" || kind === "top-experts")
    // Highest reputation first; ties keep the API's order.
    out.sort((a, b) => (b.reputation ?? 0) - (a.reputation ?? 0));
  return out.slice(0, 5);
}

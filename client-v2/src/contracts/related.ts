import { entityId } from "./entity";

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
  meta: string;
};

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
const str = (v: unknown, max = 160) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";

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
        meta: str(r.authorName, 80),
      });
    } else if (kind === "similar-jobs" || kind === "suggested-jobs") {
      const id = str(r.jobPostingId);
      if (!entityId(id) || id === exclude || !str(r.title)) continue;
      const budget =
        typeof r.budget === "number" && Number.isFinite(r.budget)
          ? usd.format(r.budget)
          : "";
      out.push({
        id,
        href: "/job/" + id,
        title: str(r.title, 200),
        meta: [str(r.area, 80), budget].filter(Boolean).join(" · "),
      });
    } else {
      const id = str(r.id);
      if (!entityId(id) || id === exclude) continue;
      const name =
        [str(r.firstName, 80), str(r.lastName, 80)].filter(Boolean).join(" ") ||
        "Community member";
      const rep =
        typeof r.reputation === "number" && Number.isSafeInteger(r.reputation)
          ? `${r.reputation} reputation`
          : "";
      out.push({
        id,
        href: "/profile/" + id,
        title: name,
        meta: [str(r.jobTitle, 80), rep].filter(Boolean).join(" · "),
      });
    }
  }
  return out.slice(0, 5);
}

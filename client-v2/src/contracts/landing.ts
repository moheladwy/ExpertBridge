import { entityId } from "./entity";
import { formatMoney } from "./job";

/** Landing showcase projections: only public fields leave the anonymous feed responses. */
export type Featured = {
  id: string;
  title: string;
  excerpt: string;
  by: string;
  initials: string;
  tags: string[];
  votes: number;
  replies: number;
};
export type OpenJob = {
  id: string;
  title: string;
  area: string;
  budget: string;
};

function obj(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("Invalid");
  return v as Record<string, unknown>;
}
function str(v: unknown, max = 400) {
  if (typeof v !== "string") throw Error("Invalid text");
  const t = v.replace(/\s+/g, " ").trim();
  return Array.from(t).length > max
    ? Array.from(t)
        .slice(0, max - 1)
        .join("") + "…"
    : t;
}
function int(v: unknown) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw Error("Invalid count");
  return v;
}
function author(v: unknown) {
  if (v == null) return "Community member";
  const a = obj(v);
  return (
    [a.firstName, a.lastName]
      .filter((x): x is string => typeof x === "string" && !!x.trim())
      .map((x) => x.trim())
      .join(" ") || "Community member"
  );
}
export function projectFeatured(value: unknown): Featured | null {
  const posts = obj(value).posts;
  if (!Array.isArray(posts)) throw Error("Invalid feed");
  for (const raw of posts) {
    try {
      const p = obj(raw);
      const id = String(p.id ?? "");
      if (!entityId(id)) continue;
      const by = author(p.author);
      return {
        id,
        title: str(p.title, 160),
        excerpt: str(p.content, 240),
        by,
        initials: by
          .split(" ")
          .map((w) => Array.from(w)[0] ?? "")
          .join("")
          .slice(0, 2)
          .toUpperCase(),
        tags: (Array.isArray(p.tags) ? p.tags : [])
          .map((t) => {
            try {
              return str(obj(t).englishName, 40);
            } catch {
              return "";
            }
          })
          .filter(Boolean)
          .slice(0, 3),
        votes: int(p.upvotes) - int(p.downvotes),
        replies: int(p.comments),
      };
    } catch {
      continue;
    }
  }
  return null;
}

export function projectJobs(value: unknown): OpenJob[] {
  const jobs = obj(value).jobPostings;
  if (!Array.isArray(jobs)) throw Error("Invalid jobs");
  const out: OpenJob[] = [];
  for (const raw of jobs) {
    try {
      const j = obj(raw);
      const id = String(j.id ?? "");
      if (
        !entityId(id) ||
        typeof j.budget !== "number" ||
        !Number.isFinite(j.budget) ||
        j.budget < 0
      )
        continue;
      out.push({
        id,
        title: str(j.title, 120),
        area: str(j.area, 80),
        // The one budget display of every job surface (#413 L8): 12.5 reads $12.50 everywhere.
        budget: formatMoney(j.budget),
      });
    } catch {
      continue;
    }
    if (out.length === 2) break;
  }
  return out;
}

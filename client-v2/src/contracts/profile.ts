import { entityId } from "./entity";
import { isAsciiDecimal } from "./decimal";

/**
 * Public profile projection. The API also returns email and phone number on public reads;
 * they never leave this module except on the owner's own editable profile.
 */
export type PublicProfile = {
  id: string;
  name: string;
  initials: string;
  firstName: string;
  lastName: string;
  username: string;
  jobTitle: string;
  bio: string;
  skills: string[];
  questions: number;
  answers: number;
  upvotes: number;
  downvotes: number;
  rating: number;
  ratingCount: number;
  reputation: number;
};
export type OwnProfile = PublicProfile & { phoneNumber: string };
export type PersonResult = {
  id: string;
  name: string;
  initials: string;
  jobTitle: string;
  bio: string;
};
export type HistoryComment = {
  id: string;
  content: string;
  postId: string | null;
  jobPostingId: string | null;
  postTitle: string;
  createdAt: string | null;
};
export type Paged<T> = { rows: T[]; page: number; totalPages: number };

function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw Error("Invalid item");
  return v as Record<string, unknown>;
}
const optional = (v: unknown, max = 200) =>
  typeof v === "string" ? v.trim().slice(0, max) : "";
const int = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
const num = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
function names(r: Record<string, unknown>) {
  const firstName = optional(r.firstName, 256);
  const lastName = optional(r.lastName, 256);
  const name =
    [firstName, lastName].filter(Boolean).join(" ") || "Community member";
  const initials = name
    .split(/\s+/)
    .map((w) => Array.from(w)[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return { firstName, lastName, name, initials };
}

export function projectProfile(v: unknown): PublicProfile {
  const p = record(v);
  const id = String(p.id ?? "");
  if (!entityId(id)) throw Error("Invalid profile");
  return {
    id,
    ...names(p),
    username: optional(p.username, 256),
    jobTitle: optional(p.jobTitle, 256),
    bio: optional(p.bio, 5000),
    skills: (Array.isArray(p.skills) ? p.skills : [])
      .map((s) => optional(s, 60))
      .filter(Boolean)
      .slice(0, 50),
    questions: int(p.postCount),
    answers: int(p.commentCount),
    upvotes: int(p.postsUpvotes) + int(p.commentsUpvotes),
    downvotes: int(p.postsDownvotes) + int(p.commentsDownvotes),
    rating: Math.min(5, num(p.rating)),
    ratingCount: int(p.ratingCount),
    reputation:
      typeof p.reputation === "number" && Number.isSafeInteger(p.reputation)
        ? p.reputation
        : 0,
  };
}
export function projectOwnProfile(v: unknown): OwnProfile {
  return {
    ...projectProfile(v),
    phoneNumber: optional(record(v).phoneNumber, 20),
  };
}
export function projectPerson(v: unknown): PersonResult {
  const p = record(v);
  const id = String(p.id ?? "");
  if (!entityId(id)) throw Error("Invalid person");
  const n = names(p);
  return {
    id,
    name: n.name,
    initials: n.initials,
    jobTitle: optional(p.jobTitle, 256),
    bio: optional(p.bio, 400),
  };
}
export function projectHistoryComment(v: unknown): HistoryComment {
  const c = record(v);
  const id = String(c.id ?? "");
  if (!entityId(id) || typeof c.content !== "string")
    throw Error("Invalid comment");
  const ref = (x: unknown) => (entityId(String(x ?? "")) ? String(x) : null);
  return {
    id,
    content: c.content.trim().slice(0, 2000),
    postId: ref(c.postId),
    jobPostingId: ref(c.jobPostingId),
    postTitle: optional(c.postTitle, 256),
    createdAt:
      typeof c.createdAt === "string" && !Number.isNaN(Date.parse(c.createdAt))
        ? c.createdAt
        : null,
  };
}
export function projectPaged<T>(
  v: unknown,
  project: (row: unknown) => T,
): Paged<T> {
  const r = record(v);
  if (!Array.isArray(r.data)) throw Error("Invalid page");
  const p = record(r.pagination);
  const rows = r.data.flatMap((row) => {
    try {
      return [project(row)];
    } catch {
      return [];
    }
  });
  const page = int(p.currentPage) || 1;
  const size = int(p.pageSize) || 1;
  const total = int(p.totalItems);
  return { rows, page, totalPages: Math.max(1, Math.ceil(total / size)) };
}

// Profile form mirrors UpdateProfileRequestValidator.
const namePattern = /^[a-zA-Z\s'-]+$/;
// Any script tag opening or closing (stricter than the API, which only rejects complete pairs).
const scriptTag = /<\/?\s*script\b/i;
const dangerous = /(javascript:|data:text\/html|on\w+\s*=)/i;
export type ProfileForm = {
  firstName: string;
  lastName: string;
  username: string;
  jobTitle: string;
  phoneNumber: string;
  bio: string;
  skills: string;
};
export type ProfileErrors = Partial<Record<keyof ProfileForm, string>>;
export function skillList(s: string) {
  return [
    ...new Set(
      s
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  ];
}
export function validateProfile(f: ProfileForm): ProfileErrors {
  const e: ProfileErrors = {};
  const nameError = (value: string) => {
    const name = value.trim();
    if (!name) return "Enter a name.";
    if (name.length > 256 || !namePattern.test(name))
      return "Use English letters, spaces, hyphens and apostrophes.";
  };
  const firstName = nameError(f.firstName);
  const lastName = nameError(f.lastName);
  if (firstName) e.firstName = firstName;
  if (lastName) e.lastName = lastName;
  const u = f.username.trim();
  if (u && (u.length > 256 || !/^[a-zA-Z0-9_.-]+$/.test(u)))
    e.username = "Use letters, numbers, dots, hyphens and underscores.";
  if (f.jobTitle.trim().length > 256)
    e.jobTitle = "Use 256 characters or fewer.";
  else if (scriptTag.test(f.jobTitle) || dangerous.test(f.jobTitle))
    e.jobTitle = "Remove script or link code.";
  const ph = f.phoneNumber.trim();
  if (ph && !/^\+?[0-9]\d{9,17}$/.test(ph))
    e.phoneNumber = "Enter 10–18 digits, optionally starting with +.";
  if (f.bio.length > 5000) e.bio = "Use 5,000 characters or fewer.";
  else if (scriptTag.test(f.bio) || dangerous.test(f.bio))
    e.bio = "Remove script or link code.";
  const skills = skillList(f.skills);
  if (skills.some((s) => s.length > 60))
    e.skills = "Keep each skill under 60 characters.";
  else if (skills.length > 30) e.skills = "List up to 30 skills.";
  return e;
}
export function profileBody(f: ProfileForm) {
  const opt = (s: string) => (s.trim() ? s.trim() : null);
  return {
    firstName: f.firstName.trim(),
    lastName: f.lastName.trim(),
    username: opt(f.username),
    jobTitle: opt(f.jobTitle),
    phoneNumber: opt(f.phoneNumber),
    bio: opt(f.bio),
    skills: skillList(f.skills),
  };
}

/** Search query parameters: normalized, bounded and safe to round-trip through the URL. */
export function searchQuery(v: string | null | undefined) {
  return (v ?? "")
    .normalize("NFC")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}
export type JobFilters = {
  query: string;
  area: string;
  minBudget: string;
  maxBudget: string;
  isRemote: boolean;
};
export function readJobFilters(p: URLSearchParams): JobFilters {
  const money = (s: string | null) => {
    const t = (s ?? "").trim();
    return isAsciiDecimal(t, 7) ? t : "";
  };
  return {
    query: searchQuery(p.get("query")),
    area: searchQuery(p.get("area")).slice(0, 120),
    minBudget: money(p.get("minBudget")),
    maxBudget: money(p.get("maxBudget")),
    isRemote: p.get("isRemote") === "true",
  };
}
export function jobFilterParams(f: JobFilters) {
  const p = new URLSearchParams();
  if (f.query) p.set("query", f.query);
  if (f.area) p.set("area", f.area);
  if (f.minBudget) p.set("minBudget", f.minBudget);
  if (f.maxBudget) p.set("maxBudget", f.maxBudget);
  if (f.isRemote) p.set("isRemote", "true");
  return p;
}

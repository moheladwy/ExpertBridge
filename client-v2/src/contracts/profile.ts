import { entityId } from "./entity";
import { isAsciiDecimal } from "./decimal";

/**
 * Public profile projection. The API also returns email and phone number, even on anonymous
 * reads (#468); they never leave this module, including on the owner's own profile.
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
  /** Approved provider or platform photo, or null for the initials fallback. */
  photo: string | null;
  /** Full skill names in API order; never truncated or re-split. */
  skills: string[];
  questions: number;
  answers: number;
  /** Votes on questions only, as the legacy profile counted them. */
  upvotes: number;
  downvotes: number;
  /** Net votes on answers, kept separate from the question totals. */
  answerScore: number;
  rating: number;
  ratingCount: number;
  reputation: number;
};
/** The owner's editable profile. Contact fields are deliberately absent (#468). */
export type OwnProfile = PublicProfile;
export type PersonResult = {
  id: string;
  name: string;
  initials: string;
  username: string;
  photo: string | null;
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
  /** Net votes on this answer. */
  score: number;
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

// Provider photos (Google) and the platform bucket the worker copies them into.
const photoHosts = [/\.googleusercontent\.com$/i, /\.s3\.amazonaws\.com$/i];
/** An https photo URL on an approved host, or null. */
export function profilePhoto(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2048) return null;
  try {
    const url = new URL(v.trim());
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !photoHosts.some((host) => host.test(url.hostname))
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

/** The API stores skill names up to 256 characters. */
export const maxSkillLength = 256;
/** Skill names exactly as stored (trimmed), in order, without truncation or a count cap. */
function skillNames(v: unknown) {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const s of v) {
    const name = typeof s === "string" ? s.trim() : "";
    if (name && name.length <= maxSkillLength && !out.includes(name))
      out.push(name);
  }
  return out;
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
    photo: profilePhoto(p.profilePictureUrl),
    skills: skillNames(p.skills),
    questions: int(p.postCount),
    answers: int(p.commentCount),
    upvotes: int(p.postsUpvotes),
    downvotes: int(p.postsDownvotes),
    answerScore: int(p.commentsUpvotes) - int(p.commentsDownvotes),
    rating: Math.min(5, num(p.rating)),
    ratingCount: int(p.ratingCount),
    reputation:
      typeof p.reputation === "number" && Number.isSafeInteger(p.reputation)
        ? p.reputation
        : 0,
  };
}
/** Same projection as public reads: the owner's contact fields are not kept either. */
export const projectOwnProfile: (v: unknown) => OwnProfile = projectProfile;
export function projectPerson(v: unknown): PersonResult {
  const p = record(v);
  const id = String(p.id ?? "");
  if (!entityId(id)) throw Error("Invalid person");
  const n = names(p);
  return {
    id,
    name: n.name,
    initials: n.initials,
    username: optional(p.username, 256),
    photo: profilePhoto(p.profilePictureUrl),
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
    score: int(c.upvotes) - int(c.downvotes),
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
/** Add a history page: page 1 replaces; later pages append only unseen rows, in order. */
export function mergePage<T extends { id: string }>(
  prev: readonly T[],
  page: number,
  rows: readonly T[],
): T[] {
  const out = page === 1 ? [] : [...prev];
  const seen = new Set(out.map((r) => r.id));
  for (const r of rows)
    if (!seen.has(r.id)) {
      seen.add(r.id);
      out.push(r);
    }
  return out;
}

// Profile form mirrors UpdateProfileRequestValidator.
const namePattern = /^[a-zA-Z\s'-]+$/;
// Any script tag opening or closing (stricter than the API, which only rejects complete pairs).
const scriptTag = /<\/?\s*script\b/i;
const dangerous = /(javascript:|data:text\/html|on\w+\s*=)/i;
/** Editable fields. There is no contact field: phone numbers are not collected. */
export type ProfileForm = {
  firstName: string;
  lastName: string;
  username: string;
  jobTitle: string;
  bio: string;
  /** Structured list; never joined into or split from a delimited string. */
  skills: string[];
};
export type ProfileErrors = Partial<Record<keyof ProfileForm, string>>;
export function toProfileForm(p: OwnProfile): ProfileForm {
  return {
    firstName: p.firstName,
    lastName: p.lastName,
    username: p.username,
    jobTitle: p.jobTitle,
    bio: p.bio,
    skills: [...p.skills],
  };
}
/** The API trims and lowercases skills before comparing them. */
const skillKey = (s: string) => s.trim().toLowerCase();
/** Add one skill exactly as typed, commas included. */
export function addSkill(
  skills: readonly string[],
  raw: string,
): { skills: string[] } | { error: string } {
  const name = raw.trim();
  if (!name) return { error: "Type a skill to add." };
  if (name.length > maxSkillLength)
    return { error: `Keep each skill to ${maxSkillLength} characters.` };
  if (skills.some((s) => skillKey(s) === skillKey(name)))
    return { error: "That skill is already listed." };
  return { skills: [...skills, name] };
}
// The username is the one optional field the API can't clear (#472); job title and bio clear
// when sent as an empty string.
const usernameKept = "Your username can’t be removed. Enter a new one or keep";
const quote = (s: string) => `“${s.length > 40 ? s.slice(0, 40) + "…" : s}”.`;
export function validateProfile(
  f: ProfileForm,
  current?: Pick<OwnProfile, "username" | "jobTitle" | "bio">,
): ProfileErrors {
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
  if (f.bio.length > 5000) e.bio = "Use 5,000 characters or fewer.";
  else if (scriptTag.test(f.bio) || dangerous.test(f.bio))
    e.bio = "Remove script or link code.";
  if (current) {
    const keep = (
      error: string | undefined,
      saved: string,
      value: string,
      message: string,
    ) =>
      !error && saved && !value.trim() ? `${message} ${quote(saved)}` : error;
    const username = keep(
      e.username,
      current.username,
      f.username,
      usernameKept,
    );
    if (username) e.username = username;
  }
  if (f.skills.some((s) => !s.trim() || s.trim().length > maxSkillLength))
    e.skills = `Keep each skill to ${maxSkillLength} characters.`;
  return e;
}
export type ProfileBody = {
  firstName: string;
  lastName: string;
  username?: string;
  /** "" clears the stored value; the API keeps a field that is left out. */
  jobTitle?: string;
  bio?: string;
  skills: string[];
};
/**
 * PUT /api/profiles body. Job title and bio are always sent, "" clearing them; a blank username
 * is omitted (it can't be cleared); phoneNumber is never sent.
 */
export function profileBody(f: ProfileForm, base?: ProfileForm): ProfileBody {
  const body: ProfileBody = {
    firstName: f.firstName.trim(),
    lastName: f.lastName.trim(),
    skills: [],
  };
  // Send job title and bio only when edited (relative to `base`, the form as opened), so an
  // untouched field never overwrites a value saved meanwhile elsewhere.
  for (const k of ["jobTitle", "bio"] as const)
    if (!base || f[k].trim() !== base[k].trim()) body[k] = f[k].trim();
  if (f.username.trim()) body.username = f.username.trim();
  const seen = new Set<string>();
  for (const s of f.skills) {
    const name = s.trim();
    if (name && !seen.has(skillKey(name))) {
      seen.add(skillKey(name));
      body.skills.push(name);
    }
  }
  return body;
}
const fieldLabels = {
  firstName: "first name",
  lastName: "last name",
  username: "username",
  jobTitle: "job title",
  bio: "bio",
  skills: "skills",
} as const;
/**
 * Fields whose saved value (the PUT readback) differs from what was sent, so success is never
 * reported for a change the API ignored. Skills compare as the API stores them.
 */
export function unsavedFields(
  sent: ProfileForm,
  saved: OwnProfile,
  base?: ProfileForm,
): string[] {
  const body = profileBody(sent, base);
  const out: string[] = [];
  for (const [label, wanted, actual] of [
    [fieldLabels.firstName, body.firstName, saved.firstName],
    [fieldLabels.lastName, body.lastName, saved.lastName],
    [fieldLabels.username, body.username, saved.username],
    [fieldLabels.jobTitle, body.jobTitle, saved.jobTitle],
    [fieldLabels.bio, body.bio, saved.bio],
  ] as const) {
    const leftOut =
      wanted === undefined &&
      (label === fieldLabels.jobTitle || label === fieldLabels.bio);
    if (!leftOut && (wanted ?? "") !== actual) out.push(label);
  }
  const want = body.skills.map(skillKey).sort();
  const got = saved.skills.map(skillKey).sort();
  if (want.length !== got.length || want.some((s, i) => s !== got.at(i)))
    out.push(fieldLabels.skills);
  return out;
}

/** The search API accepts 2–200 characters and returns at most `limit` (≤ 100) matches. */
export const searchMin = 2;
export const searchMax = 200;
export const searchLimit = 100;
/** Search query parameters: normalized, bounded and safe to round-trip through the URL. */
export function searchQuery(v: string | null | undefined) {
  let q = (v ?? "")
    .normalize("NFC")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (q.length > searchMax) {
    // Never split a surrogate pair at the boundary.
    q = q.slice(0, searchMax);
    if (/[\uD800-\uDBFF]$/.test(q)) q = q.slice(0, -1);
    q = q.trimEnd();
  }
  return q;
}
/** True when a normalized query satisfies the API's length rule. */
export function searchable(q: string) {
  return q.length >= searchMin && q.length <= searchMax;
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

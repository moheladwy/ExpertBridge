import {
  editedAfter,
  projectMedia,
  projectTags,
  publicHandle,
  type Media,
} from "./post";
import { entityId } from "./entity";
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Invalid item");
  return value as Record<string, unknown>;
}
function text(value: unknown) {
  if (typeof value !== "string") throw Error("Invalid text");
  return value.trim();
}
function optional(value: unknown, max = 80) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function date(value: unknown) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? value
    : null;
}
/** Public identity only: display name, profile link and handle. Never user IDs or contact data. */
export type Author = {
  name: string;
  profileId: string | null;
  handle: string | null;
  jobTitle: string;
};
function author(value: unknown): Author {
  const fallback = {
    name: "Community member",
    profileId: null,
    handle: null,
    jobTitle: "",
  };
  if (value == null) return fallback;
  const a = record(value);
  const name =
    [a.firstName, a.lastName]
      .filter((n) => n != null)
      .map(text)
      .join(" ")
      .trim() || fallback.name;

  return {
    name,
    profileId: entityId(a.id) ? a.id : null,
    handle: publicHandle(a.username),
    jobTitle: optional(a.jobTitle),
  };
}
function count(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid count");
  return value;
}
export function projectPost(id: string, value: unknown) {
  const p = record(value);
  if (p.id !== id || !text(p.title)) throw Error("Unexpected post");
  const createdAt = date(p.createdAt);
  const language = optional(p.language, 20);
  return {
    title: text(p.title),
    content: text(p.content),
    by: author(p.author).name,
    author: author(p.author),
    createdAt,
    editedAt: editedAfter(createdAt, p.lastModified),
    votes: count(p.upvotes) - count(p.downvotes),
    tags: projectTags(p.tags, language),
  };
}
export type ThreadComment = {
  id: string | null;
  by: string;
  author: Author;
  createdAt: string | null;
  editedAt: string | null;
  content: string;
  votes: number;
};
export type ThreadRow = ThreadComment & { replies: ThreadComment[] };
/** Public display fields of one comment DTO (list rows, or the reply to a write). */
export function threadComment(input: unknown): ThreadComment {
  const row = record(input);
  // Comment ids are public URL anchors (notification deep links use #comment-<id>).
  const anchor = typeof row.id === "string" && entityId(row.id) ? row.id : null;
  const n = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
  const by = author(row.author);
  const createdAt = date(row.createdAt);
  return {
    id: anchor,
    by: by.name,
    author: by,
    createdAt,
    editedAt: editedAfter(createdAt, row.lastModified),
    content: text(row.content),
    votes: n(row.upvotes) - n(row.downvotes),
  };
}
export function projectComments(
  id: string,
  value: unknown,
  field: "postId" | "jobPostingId" = "postId",
): ThreadRow[] {
  function comment(input: unknown): ThreadComment {
    const row = record(input);
    const parent = field === "postId" ? row.postId : row.jobPostingId;
    if (parent !== id) throw Error("Unexpected parent reference");
    return threadComment(row);
  }
  if (!Array.isArray(value)) throw Error("Invalid discussion");
  // The public API groups replies of every depth under their root.
  return value.map((input) => {
    const replies = record(input).replies ?? [];
    if (!Array.isArray(replies)) throw Error("Invalid replies");
    return { ...comment(input), replies: replies.map(comment) };
  });
}

export type ThreadOrder = "oldest" | "newest" | "votes" | "replies";
export const threadOrders: { value: ThreadOrder; label: string }[] = [
  { value: "oldest", label: "Oldest" },
  { value: "newest", label: "Newest" },
  { value: "votes", label: "Most upvoted" },
  { value: "replies", label: "Most replies" },
];
/** Legacy CommentsSection sorts: roots only, stable, replies stay chronological. */
export function orderThread(rows: ThreadRow[], order: ThreadOrder) {
  const time = (c: ThreadComment) =>
    c.createdAt ? Date.parse(c.createdAt) : 0;
  const score = (r: ThreadRow) => {
    switch (order) {
      case "oldest":
        return -time(r);
      case "newest":
        return time(r);
      case "votes":
        return r.votes;
      case "replies":
        return r.replies.length;
    }
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => score(b.row) - score(a.row) || a.index - b.index)
    .map(({ row }) => row);
}
export function threadSize(rows: ThreadRow[]) {
  return rows.reduce((n, r) => n + 1 + r.replies.length, 0);
}
/**
 * Reconcile a write's reply into the thread: replace an existing comment in place, or add a
 * new root, or add a reply under the root that holds its parent (the API nests every depth
 * under the root).
 */
export function placeComment(
  rows: ThreadRow[],
  row: ThreadComment,
  parentId: string | null,
): ThreadRow[] {
  const id = row.id;
  const exists = rows.some(
    (r) => r.id === id || r.replies.some((c) => c.id === id),
  );
  if (id && exists)
    return rows.map((r) =>
      r.id === id
        ? { ...row, replies: r.replies }
        : { ...r, replies: r.replies.map((c) => (c.id === id ? row : c)) },
    );
  if (!parentId) return [...rows, { ...row, replies: [] }];
  return rows.map((r) =>
    r.id === parentId || r.replies.some((c) => c.id === parentId)
      ? { ...r, replies: [...r.replies, row] }
      : r,
  );
}
/** Which root holds a comment, for revealing fragment targets inside collapsed replies. */
export function rootOf(rows: ThreadRow[], id: string) {
  for (const r of rows)
    if (r.id === id || r.replies.some((c) => c.id === id)) return r.id;
  return null;
}

/** Member view of one comment: personal vote and ownership, never rendered for guests. */
export type MemberComment = {
  id: string;
  authorId: string;
  content: string;
  upvotes: number;
  downvotes: number;
  vote: "up" | "down" | null;
  media: Media[];
};
export function projectMemberComment(value: unknown): MemberComment {
  const c = record(value);
  if (typeof c.id !== "string" || !entityId(c.id))
    throw Error("Invalid comment");
  const n = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
  return {
    id: c.id,
    authorId: typeof c.authorId === "string" ? c.authorId : "",
    content: typeof c.content === "string" ? c.content : "",
    upvotes: n(c.upvotes),
    downvotes: n(c.downvotes),
    vote: c.isUpvoted === true ? "up" : c.isDownvoted === true ? "down" : null,
    media: projectMedia(c.medias),
  };
}
/** Flatten roots and replies of every depth into one id-keyed map. */
export function memberThread(value: unknown) {
  const out = new Map<string, MemberComment>();
  const walk = (rows: unknown) => {
    if (!Array.isArray(rows)) return;
    for (const r of rows) {
      try {
        const c = projectMemberComment(r);
        out.set(c.id, c);
      } catch {
        /* skip malformed rows */
      }
      walk((r as Record<string, unknown> | null)?.replies);
    }
  };
  walk(value);
  return out;
}
export function commentError(text: string) {
  const t = text.trim();
  if (!t) return "Write something first.";
  if (t.length > 5000) return "Use 5,000 characters or fewer.";
  return null;
}

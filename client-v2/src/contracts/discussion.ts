import { projectMedia, type Media } from "./post";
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
function author(value: unknown) {
  if (value == null) return "Community member";
  const a = record(value);
  return (
    [a.firstName, a.lastName]
      .filter((n) => n != null)
      .map(text)
      .join(" ")
      .trim() || "Community member"
  );
}
function count(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error("Invalid count");
  return value;
}
export function projectPost(id: string, value: unknown) {
  const p = record(value);
  if (p.id !== id || !text(p.title)) throw Error("Unexpected post");
  return {
    title: text(p.title),
    content: text(p.content),
    by: author(p.author),
    votes: count(p.upvotes) - count(p.downvotes),
  };
}
export type ThreadComment = {
  id: string | null;
  by: string;
  content: string;
  votes: number;
};
export function projectComments(
  id: string,
  value: unknown,
  field: "postId" | "jobPostingId" = "postId",
) {
  function comment(input: unknown): ThreadComment {
    const row = record(input);
    const parent = field === "postId" ? row.postId : row.jobPostingId;
    if (parent !== id) throw Error("Unexpected parent reference");
    // Comment ids are public URL anchors (notification deep links use #comment-<id>).
    const anchor =
      typeof row.id === "string" && entityId(row.id) ? row.id : null;
    const n = (v: unknown) =>
      typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    return {
      id: anchor,
      by: author(row.author),
      content: text(row.content),
      votes: n(row.upvotes) - n(row.downvotes),
    };
  }
  if (!Array.isArray(value)) throw Error("Invalid discussion");
  // The public API groups replies of every depth under their root.
  return value.map((input) => {
    const replies = record(input).replies ?? [];
    if (!Array.isArray(replies)) throw Error("Invalid replies");
    return { ...comment(input), replies: replies.map(comment) };
  });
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

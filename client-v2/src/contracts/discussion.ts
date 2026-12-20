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
export function projectComments(id: string, value: unknown) {
  function comment(input: unknown) {
    const row = record(input);
    if (row.postId !== id) throw Error("Unexpected post reference");
    // Comment ids are public URL anchors (notification deep links use #comment-<id>).
    const anchor =
      typeof row.id === "string" && entityId(row.id) ? row.id : null;
    return { id: anchor, by: author(row.author), content: text(row.content) };
  }
  if (!Array.isArray(value)) throw Error("Invalid discussion");
  // The public API groups replies of every depth under their root.
  return value.map((input) => {
    const replies = record(input).replies ?? [];
    if (!Array.isArray(replies)) throw Error("Invalid replies");
    return { ...comment(input), replies: replies.map(comment) };
  });
}

"use client";
import { applyVote, type FeedPost } from "@/contracts/post";
import type { JobPosting } from "@/contracts/job";
import type { EntityStore } from "@/browser/entity-store";
import type { Session } from "@/browser/session";

/**
 * Writes that every list and detail share. Each one is applied to the viewer's store, so the
 * feed, the detail page and a later Back all show the same result, and a failure rolls back.
 */
export async function votePost(
  store: EntityStore,
  session: Session,
  api: string,
  post: FeedPost,
  direction: "up" | "down",
) {
  const undo = store.patch("post", post.id, (p) => applyVote(p, direction));
  try {
    const { vote } = await import("@/browser/posts");
    store.put("post", await vote(session, api, post.id, direction));
  } catch (error) {
    undo();
    throw error;
  }
}
export async function removePost(
  store: EntityStore,
  session: Session,
  api: string,
  id: string,
) {
  const { deletePost } = await import("@/browser/posts");
  await deletePost(session, api, id);
  store.remove("post", id);
}
export async function voteJobPosting(
  store: EntityStore,
  session: Session,
  api: string,
  job: JobPosting,
  direction: "up" | "down",
) {
  const undo = store.patch("job", job.id, (j) => applyVote(j, direction));
  try {
    const { voteJob } = await import("@/browser/jobs");
    store.put("job", await voteJob(session, api, job.id, direction));
  } catch (error) {
    undo();
    throw error;
  }
}
export async function removeJobPosting(
  store: EntityStore,
  session: Session,
  api: string,
  id: string,
) {
  const { deleteJob } = await import("@/browser/jobs");
  await deleteJob(session, api, id);
  store.remove("job", id);
}
/** Keep list counts in step with a thread change made on the detail page. */
export function countReplies(
  store: EntityStore | null,
  kind: "post" | "job",
  id: string,
  delta: number,
) {
  if (!store) return;
  if (kind === "post")
    store.put("post", bump(store.get("post", id), "replies", delta));
  else store.put("job", bump(store.get("job", id), "comments", delta));
}
function bump<T extends object>(
  value: T | undefined,
  field: keyof T,
  delta: number,
): T {
  if (!value) return value as unknown as T;
  const n = value[field];
  return typeof n === "number"
    ? { ...value, [field]: Math.max(0, n + delta) }
    : value;
}

"use client";
import type { FeedPost } from "@/contracts/post";
import type { JobPosting } from "@/contracts/job";
import type { EntityStore } from "@/browser/entity-store";
import type { Session } from "@/browser/session";
import { useState } from "react";
import { useViewer } from "../entities";

/**
 * Writes that every list and detail share. Each one is applied to the viewer's store that was
 * current when it started (a store of an ended session ignores it), so the feed, search, the
 * detail page and a later Back all show the same result. A failure removes only its own change;
 * a success takes only the vote from the answer, so a reply count or an application confirmed
 * while the vote was in flight is never replaced by the answer's older copy of them (L3).
 */
export async function votePost(
  store: EntityStore,
  session: Session,
  api: string,
  post: FeedPost,
  direction: "up" | "down",
) {
  const undo = store.optimistic("post", post.id, { type: "vote", direction });
  try {
    const { vote } = await import("@/browser/posts");
    undo.confirm(await vote(session, api, post.id, direction));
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
  const undo = store.optimistic("job", job.id, { type: "vote", direction });
  try {
    const { voteJob } = await import("@/browser/jobs");
    undo.confirm(await voteJob(session, api, job.id, direction));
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
/**
 * Inline votes and owner delete for shared cards (feeds and search): one vote at a time per
 * list, a failure explained in `notice`, and delete offered only on the viewer's own cards.
 */
export function useCardActions(store: EntityStore | null) {
  const { session, api, member } = useViewer();
  const [voting, setVoting] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  async function vote(entity: FeedPost | JobPosting, direction: "up" | "down") {
    if (!store || !session || voting) return;
    setVoting(entity.id);
    setNotice("");
    try {
      if ("replies" in entity)
        await votePost(store, session, api, entity, direction);
      else await voteJobPosting(store, session, api, entity, direction);
    } catch (error) {
      const { describeFailure } = await import("@/browser/failures");
      setNotice(describeFailure(error));
    } finally {
      setVoting(null);
    }
  }
  function remove(entity: FeedPost | JobPosting) {
    if (!store || !member || !session) return undefined;
    if (entity.author.profileId !== member.profileId) return undefined;
    return "replies" in entity
      ? () => removePost(store, session, api, entity.id)
      : () => removeJobPosting(store, session, api, entity.id);
  }
  return {
    canVote: Boolean(session),
    voting,
    notice,
    vote: (entity: FeedPost | JobPosting, direction: "up" | "down") =>
      void vote(entity, direction),
    remove,
  };
}

/**
 * Keep list counts in step with a thread change made on the detail page. A parent this viewer
 * has not loaded is simply not cached: the write still succeeded.
 */
export function countReplies(
  store: EntityStore | null,
  kind: "post" | "job",
  id: string,
  delta: number,
) {
  if (delta) store?.adjust(kind, id, { type: "replies", delta });
}

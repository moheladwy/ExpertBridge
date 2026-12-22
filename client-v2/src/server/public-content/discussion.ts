import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { projectPost, projectComments } from "@/contracts/discussion";
import { readResource } from "./upstream";
import { handedOff } from "./handoff";

export async function readDiscussion(id: string) {
  // Both reads start together (one upstream round trip, not two); the decision is unchanged.
  const [post, comments] = await Promise.all([
    readResource({ kind: "post", id }, (data) => projectPost(id, data)),
    readResource({ kind: "post-comments", id }, (data) =>
      projectComments(id, data),
    ),
  ]);
  if (post.kind !== "ok") return post;
  // The comment read re-checks hidden/banned/deleted visibility. Only an affirmative answer
  // exposes the post: denied, throttled, malformed or unreachable checks withhold it.
  if (comments.kind !== "ok") return comments;
  return { kind: "ok", post: post.value, comments } as const;
}

// Memoize the complete visibility decision for metadata and page, not one user's DTO.
export const discussion = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  const model = await handedOff("post", id, readDiscussion);
  if (model.kind === "missing") notFound();
  return model;
});

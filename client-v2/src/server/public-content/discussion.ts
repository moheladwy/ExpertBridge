import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { projectPost, projectComments } from "@/contracts/discussion";
import { readResource } from "./upstream";

// Memoize the complete visibility decision for metadata and page, not one user's DTO.
export const discussion = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  const post = await readResource({ kind: "post", id }, (data) =>
    projectPost(id, data),
  );
  if (post.kind === "missing") notFound();
  if (post.kind !== "ok") return post;
  const comments = await readResource({ kind: "post-comments", id }, (data) =>
    projectComments(id, data),
  );
  // This endpoint re-checks visibility: never keep a title after removal.
  if (comments.kind === "missing") notFound();
  if (comments.kind === "denied") return comments;
  return { kind: "ok", post: post.value, comments } as const;
});

import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { trustedOrigin } from "@/contracts/origin";
import { entityId } from "@/contracts/entity";
import { projectPost, projectComments } from "@/contracts/discussion";

async function get<T>(path: string, project: (input: unknown) => T) {
  try {
    const res = await fetch(trustedOrigin(process.env.SERVER_API_URL) + path, {
      cache: "no-store",
      credentials: "omit",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 404) return { kind: "missing" } as const;
    if (res.status === 401 || res.status === 403)
      return { kind: "denied" } as const;
    if (res.status === 429) return { kind: "limited" } as const;
    if (!res.ok) return { kind: "offline" } as const;
    try {
      return { kind: "ok", value: project(await res.json()) } as const;
    } catch {
      return { kind: "invalid" } as const;
    }
  } catch {
    return { kind: "offline" } as const;
  }
}
// Memoize the complete visibility decision for metadata and page, not one user's DTO.
export const discussion = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  const path = "/api/posts/" + id;
  const post = await get(path, (data) => projectPost(id, data));
  if (post.kind === "missing") notFound();
  if (post.kind !== "ok") return post;
  const comments = await get(path + "/comments", (data) =>
    projectComments(id, data),
  );
  // This endpoint re-checks visibility: never keep a title after removal.
  if (comments.kind === "missing") notFound();
  if (comments.kind === "denied") return comments;
  return { kind: "ok", post: post.value, comments } as const;
});

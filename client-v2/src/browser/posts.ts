import { entityId } from "../contracts/entity";
import {
  projectFeedPage,
  projectFeedPost,
  validatePost,
  validatePostEdit,
  maxPostMedia,
  type FeedPage,
  type PostForm,
} from "../contracts/post";
import { apiRequest, ApiFailure, type Send } from "./api";
import { mediaBody } from "./storage";
import { readJson, settle } from "./failures";
import type { Session } from "./session";

const pageSize = 10;
export type Cursor = {
  page: number;
  after: number | null;
  lastIdCursor: string | null;
  embedding: string | null;
};
export const firstCursor: Cursor = {
  page: 1,
  after: null,
  lastIdCursor: null,
  embedding: null,
};

/** Guests read the anonymous feed; members get the personalized feed for their session. */
export async function loadFeed(
  session: Session | null,
  api: string,
  cursor: Cursor,
  send?: Send,
): Promise<FeedPage & { cursor: Cursor | null }> {
  const body: Record<string, unknown> = { pageSize, page: cursor.page };
  if (cursor.after !== null) body.after = cursor.after;
  if (cursor.lastIdCursor) body.lastIdCursor = cursor.lastIdCursor;
  if (cursor.embedding) body.embedding = cursor.embedding;
  const page = projectFeedPage(
    await readJson(
      await apiRequest(session, api, "POST", "/api/posts/feed", { body, send }),
    ),
  );
  return {
    ...page,
    cursor: page.next ? { page: cursor.page + 1, ...page.next } : null,
  };
}

function id(postId: string) {
  if (!entityId(postId)) throw new ApiFailure("missing");
  return encodeURIComponent(postId);
}

export async function vote(
  session: Session,
  api: string,
  postId: string,
  direction: "up" | "down",
  send?: Send,
) {
  const path = `/api/posts/${id(postId)}/${direction === "up" ? "upvote" : "downvote"}`;
  return projectFeedPost(
    await readJson(await apiRequest(session, api, "PATCH", path, { send })),
  );
}

export async function readPost(
  session: Session | null,
  api: string,
  postId: string,
  send?: Send,
) {
  const post = projectFeedPost(
    await readJson(
      await apiRequest(session, api, "GET", `/api/posts/${id(postId)}`, {
        send,
      }),
    ),
  );
  if (post.id !== postId) throw new ApiFailure("missing");
  return post;
}

export async function createPost(
  session: Session,
  api: string,
  form: PostForm,
  media: { key: string; type: string }[],
  send?: Send,
) {
  if (Object.keys(validatePost(form)).length || media.length > maxPostMedia)
    throw new ApiFailure("invalid");
  const list = mediaBody(media);
  const body = {
    title: form.title.trim(),
    content: form.content.trim(),
    ...(list.length ? { media: list } : {}),
  };
  return projectFeedPost(
    await readJson(
      await apiRequest(session, api, "POST", "/api/posts", { body, send }),
    ),
  );
}

export async function editPost(
  session: Session,
  api: string,
  postId: string,
  form: PostForm,
  send?: Send,
) {
  if (Object.keys(validatePostEdit(form)).length)
    throw new ApiFailure("invalid");
  const body = { title: form.title.trim(), content: form.content.trim() };
  return projectFeedPost(
    await readJson(
      await apiRequest(session, api, "PATCH", `/api/posts/${id(postId)}`, {
        body,
        send,
      }),
    ),
  );
}

export async function deletePost(
  session: Session,
  api: string,
  postId: string,
  send?: Send,
) {
  const res = await apiRequest(
    session,
    api,
    "DELETE",
    `/api/posts/${id(postId)}`,
    { send },
  );
  if (res.status === 404) return;
  await settle(res);
}

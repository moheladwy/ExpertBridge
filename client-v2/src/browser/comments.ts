import { entityId } from "../contracts/entity";
import {
  commentError,
  memberThread,
  projectComments,
  projectMemberComment,
  threadComment,
  type MemberComment,
  type ThreadComment,
  type ThreadRow,
} from "../contracts/discussion";
import { apiRequest, ApiFailure, type Send } from "./api";
import { mediaBody } from "./storage";
import { readJson, recoverRead, settle } from "./failures";
import type { Session } from "./session";

export type Parent = { kind: "post" | "job"; id: string };
const seg = (id: string) => {
  if (!entityId(id)) throw new ApiFailure("missing");
  return encodeURIComponent(id);
};
const listPath = (p: Parent) =>
  p.kind === "post"
    ? `/api/posts/${seg(p.id)}/comments`
    : `/api/jobPostings/${seg(p.id)}/comments`;

export async function memberComments(
  session: Session | null,
  api: string,
  parent: Parent,
  send?: Send,
) {
  return memberThread(
    await readJson(
      await apiRequest(session, api, "GET", listPath(parent), { send }),
    ),
  );
}
/**
 * One viewer read of a thread: the public rows (authoritative once this read succeeds, so
 * rows missing from the server render can be shown) and the member's votes and ownership.
 */
export async function readThread(
  session: Session | null,
  api: string,
  parent: Parent,
  send?: Send,
): Promise<{ rows: ThreadRow[]; member: Map<string, MemberComment> }> {
  const data = await recoverRead(session, async () =>
    readJson(await apiRequest(session, api, "GET", listPath(parent), { send })),
  );
  return {
    rows: projectComments(
      parent.id,
      data,
      parent.kind === "post" ? "postId" : "jobPostingId",
    ),
    member: memberThread(data),
  };
}
/** A write's reply, for reconciling the thread without waiting for a re-read. */
export type Written = {
  member: MemberComment;
  row: ThreadComment;
  parentId: string | null;
};
function written(value: unknown): Written {
  const member = projectMemberComment(value);
  const raw = value as Record<string, unknown>;
  let row: ThreadComment;
  try {
    row = { ...threadComment(value), id: member.id };
  } catch {
    // The write succeeded; a reply without display fields must not turn it into a failure.
    row = {
      id: member.id,
      by: "Community member",
      author: {
        name: "Community member",
        profileId: null,
        handle: null,
        jobTitle: "",
      },
      createdAt: null,
      editedAt: null,
      content: member.content,
      votes: member.upvotes - member.downvotes,
    };
  }
  return {
    member,
    row,
    parentId: entityId(raw.parentCommentId) ? raw.parentCommentId : null,
  };
}
export async function addComment(
  session: Session,
  api: string,
  parent: Parent,
  content: string,
  replyTo: string | null,
  send?: Send,
  media: { key: string; type: string }[] = [],
) {
  if (commentError(content) || (replyTo !== null && !entityId(replyTo)))
    throw new ApiFailure("invalid");
  const body: Record<string, string> = { content: content.trim() };
  body[parent.kind === "post" ? "postId" : "jobPostingId"] = parent.id;
  if (replyTo) body.parentCommentId = replyTo;
  // Never a silent subset: an incomplete or oversized list fails before transport.
  const list = mediaBody(media);
  const payload = list.length ? { ...body, media: list } : body;
  return written(
    await readJson(
      await apiRequest(session, api, "POST", "/api/comments", {
        body: payload,
        send,
      }),
    ),
  );
}
export async function voteComment(
  session: Session,
  api: string,
  id: string,
  direction: "up" | "down",
  send?: Send,
) {
  const path = `/api/comments/${seg(id)}/${direction === "up" ? "upvote" : "downvote"}`;
  return projectMemberComment(
    await readJson(await apiRequest(session, api, "PATCH", path, { send })),
  );
}
export async function editComment(
  session: Session,
  api: string,
  id: string,
  content: string,
  send?: Send,
) {
  if (commentError(content)) throw new ApiFailure("invalid");
  return written(
    await readJson(
      await apiRequest(session, api, "PATCH", `/api/comments/${seg(id)}`, {
        body: { content: content.trim() },
        send,
      }),
    ),
  );
}
export async function deleteComment(
  session: Session,
  api: string,
  id: string,
  send?: Send,
) {
  const res = await apiRequest(
    session,
    api,
    "DELETE",
    `/api/comments/${seg(id)}`,
    { send },
  );
  if (res.status === 404) return;
  await settle(res);
}

"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { observeVerdict } from "@/browser/visibility";
import { Icon } from "@/design-system/identity";
import { withReturn } from "@/contracts/return-to";
import { threadSize } from "@/contracts/discussion";
import { useAccess } from "../access";
import { ShareTool } from "../share";
import { MediaGallery } from "./post-card";
import { CommentForm, replyCopy, useThreadScope } from "../comments";
import { useEntity, useViewer } from "../entities";
import { OwnerTools } from "./owner-tools";
import { removePost, votePost } from "./mutations";

/**
 * Replaces stale server-rendered content when this viewer's read proves the post or job is
 * gone or no longer visible: a 404/403 for the resource overrides the server snapshot.
 */
export function Unavailable({
  kind,
  id,
  noun,
  children,
}: {
  kind: "post" | "job";
  id: string;
  noun: "post" | "job";
  children: ReactNode;
}) {
  const { snapshot } = useEntity(kind, id);
  // The thread read is the API's public-visibility read: its 403 or 404 is newer than the
  // server's proof and withholds the item on every surface (document body and title through
  // features/visibility ProofGate, cards and panels). A transient failure hides just the thread.
  const scope = useThreadScope();
  const thread =
    scope?.parent.kind === kind &&
    scope.parent.id === id &&
    (scope.status === "missing" || scope.status === "denied")
      ? scope.status
      : null;
  useEffect(() => {
    if (thread) observeVerdict(kind, id, thread);
  }, [thread, kind, id]);
  const gone =
    snapshot.status === "missing" || snapshot.status === "denied"
      ? snapshot.status
      : thread;
  if (!gone) return <>{children}</>;
  return (
    <section className="stack card" aria-labelledby="gone-title">
      <Icon name="circle-alert" />
      <h1 id="gone-title">
        {noun === "post" ? "Post unavailable" : "Job unavailable"}
      </h1>
      <p>
        {gone === "missing"
          ? `This ${noun} no longer exists.`
          : `This ${noun} is restricted.`}
      </p>
      <Link className="action" href={noun === "post" ? "/home" : "/jobs"}>
        {noun === "post" ? "Back to the community" : "Browse jobs"}
      </Link>
    </section>
  );
}

/** Member layer over the server-rendered post: one shared viewer snapshot for votes, media and owner tools. */
export function PostActions({
  postId,
  votes,
  replies,
  self,
  shareUrl,
}: {
  postId: string;
  votes: number;
  replies: number | null;
  self: string;
  shareUrl: string;
}) {
  const access = useAccess();
  const { member, session, api } = useViewer();
  const { store, value: post, snapshot, retry } = useEntity("post", postId);
  const thread = useThreadScope();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const router = useRouter();
  const net = post ? post.upvotes - post.downvotes : votes;
  const count = thread?.rows ? threadSize(thread.rows) : replies;
  async function vote(direction: "up" | "down") {
    if (!member || !session || !post || !store || busy) return;
    setBusy(true);
    setNotice("");
    try {
      await votePost(store, session, api, post, direction);
    } catch (error) {
      const { describeFailure } = await import("@/browser/failures");
      setNotice(describeFailure(error));
    } finally {
      setBusy(false);
    }
  }
  // A failed read is always retryable, even while a copy this viewer loaded earlier is shown.
  const failed = snapshot.status === "failed";
  return (
    <>
      {post && <MediaGallery media={post.media} limit={10} />}
      <div className="posttool divide">
        {member && post ? (
          <>
            <button
              type="button"
              className={post.vote === "up" ? "tool on" : "tool"}
              aria-pressed={post.vote === "up"}
              aria-label={`Upvote, ${net} net votes`}
              disabled={busy}
              onClick={() => void vote("up")}
            >
              <Icon name="arrow-up" />
              {net}
            </button>
            <button
              type="button"
              className={post.vote === "down" ? "ico on" : "ico"}
              aria-pressed={post.vote === "down"}
              aria-label="Downvote"
              title="Downvote"
              disabled={busy}
              onClick={() => void vote("down")}
            >
              <Icon name="arrow-down" />
            </button>
          </>
        ) : access.kind === "checking" || member ? (
          // A member whose read failed or is pending sees the public count, not a sign-in link.
          <span className="tool" aria-label={`${net} net votes`}>
            <Icon name="arrow-up" />
            {net} net votes
          </span>
        ) : (
          <Link
            className="tool"
            href={withReturn("/login", self)}
            aria-label={`Sign in to vote, ${net} net votes`}
          >
            <Icon name="arrow-up" />
            {net} net votes
          </Link>
        )}
        <a className="tool" href="#replies">
          <Icon name="message-square" />
          {count === null
            ? "Replies"
            : `${count} ${count === 1 ? "reply" : "replies"}`}
        </a>
        <ShareTool url={shareUrl} />
        {member &&
          session &&
          store &&
          post?.author.profileId === member.profileId && (
            <OwnerTools
              noun="question"
              edit={`/posts/${postId}/edit`}
              remove={async () => {
                await removePost(store, session, api, postId);
                router.push("/home");
              }}
            />
          )}
      </div>
      {failed && (
        <div className="stack snug">
          <p role="status" className="small muted">
            {post
              ? "This post could not be refreshed. Showing what you loaded earlier."
              : member
                ? "Your vote and owner tools could not load."
                : "Attachments could not load."}
          </p>
          <button type="button" className="btn outline" onClick={retry}>
            Try again
          </button>
        </div>
      )}
      <p role="alert" className={notice ? "alert" : undefined}>
        {notice}
      </p>
    </>
  );
}

export function ReplyForm({ postId, self }: { postId: string; self: string }) {
  return (
    <CommentForm
      parent={{ kind: "post", id: postId }}
      self={self}
      copy={replyCopy}
    />
  );
}

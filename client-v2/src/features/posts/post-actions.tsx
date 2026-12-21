"use client";
import { asyncEvent } from "@/features/async-event";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "@/design-system/identity";
import { applyVote, type FeedPost } from "@/contracts/post";
import { withReturn } from "@/contracts/return-to";
import { useAccess } from "../access";
import { ShareTool } from "../share";
import { MediaGallery } from "./post-card";
import { trustedOrigin } from "@/contracts/origin";
import { CommentForm, replyCopy } from "../comments";

/** Member layer over the server-rendered post: personal vote state, voting and owner edit. */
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
  const member = access.kind === "ready" ? access : null;
  const [post, setPost] = useState<FeedPost | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState(false);
  const router = useRouter();
  const ready = access.kind !== "checking";
  useEffect(() => {
    if (!ready) return;
    let live = true;
    // Guests read anonymously too: attached media URLs are signed and never server-rendered.
    import("@/browser/posts")
      .then(({ readPost }) =>
        readPost(
          member?.session ?? null,
          member?.origin ?? trustedOrigin(process.env.NEXT_PUBLIC_API_URL),
          postId,
        ),
      )
      .then((p) => {
        if (live) setPost(p);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [ready, member, postId]);

  const net = post ? post.upvotes - post.downvotes : votes;
  async function vote(direction: "up" | "down") {
    if (!member || !post || busy) return;
    setBusy(true);
    setNotice("");
    const before = post;
    setPost(applyVote(post, direction));
    try {
      const { vote } = await import("@/browser/posts");
      setPost(await vote(member.session, member.origin, postId, direction));
    } catch (error) {
      setPost(before);
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      setNotice(
        error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable,
      );
    } finally {
      setBusy(false);
    }
  }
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
          {replies === null
            ? "Replies"
            : `${replies} ${replies === 1 ? "reply" : "replies"}`}
        </a>
        <ShareTool url={shareUrl} />
        {member && post?.author.profileId === member.profileId && (
          <>
            <Link className="tool" href={`/posts/${postId}/edit`}>
              <Icon name="pencil" />
              Edit
            </Link>
            <button
              type="button"
              className="tool eb-danger"
              onClick={() => {
                setConfirming(true);
              }}
            >
              <Icon name="trash-2" />
              Delete
            </button>
          </>
        )}
      </div>
      {confirming && member && (
        <div className="stack snug" role="group" aria-label="Confirm delete">
          <p>Delete this post and its replies? This cannot be undone.</p>
          <div className="actions">
            <button
              type="button"
              className="btn eb-danger"
              disabled={busy}
              onClick={asyncEvent(async () => {
                setBusy(true);
                setNotice("");
                try {
                  const { deletePost } = await import("@/browser/posts");
                  await deletePost(member.session, member.origin, postId);
                  const { forgetFeeds } = await import("./feed");
                  forgetFeeds();
                  router.push("/home");
                } catch (error) {
                  const { failureCopy, ApiFailure } =
                    await import("@/browser/api");
                  setNotice(
                    error instanceof ApiFailure
                      ? failureCopy[error.kind]
                      : failureCopy.unavailable,
                  );
                  setBusy(false);
                }
              })}
            >
              Delete permanently
            </button>
            <button
              type="button"
              className="btn outline"
              onClick={() => {
                setConfirming(false);
              }}
            >
              Keep post
            </button>
          </div>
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

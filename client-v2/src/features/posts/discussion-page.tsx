import type { Metadata } from "next";
import Link from "next/link";
import { discussion } from "@/server/public-content/discussion";
import type { ThreadComment } from "@/contracts/discussion";
import { trustedOrigin } from "@/contracts/origin";
import { Icon } from "@/design-system/identity";
import { Site } from "../site";
import { CommunityAside } from "./aside";
import { PostActions, ReplyForm } from "./post-actions";
import { CommentScope, CommentTools } from "../comments";

export function canonical(id: string) {
  return trustedOrigin(process.env.SITE_ORIGIN) + "/posts/" + id;
}

/** C04 and C06 share one canonical document: /posts/:id. */
export async function discussionMetadata(postId: string): Promise<Metadata> {
  const model = await discussion(postId);
  if (model.kind !== "ok") return { title: "Post unavailable · ExpertBridge" };
  const { title, content } = model.post;
  const description = Array.from(
    content
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/gu, " ")
      .trim(),
  )
    .slice(0, 155)
    .join("");
  const url = canonical(postId);
  return {
    title: `${title} · ExpertBridge`,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      title,
      description,
      url,
      siteName: "ExpertBridge",
    },
  };
}

const reasons = {
  denied: "This post is restricted.",
  limited: "Too many requests. Wait a moment and try again.",
  offline: "The community is temporarily unavailable.",
  invalid: "We couldn’t read this post.",
};

function By({ name }: { name: string }) {
  const initials = name
    .split(/\s+/)
    .map((w) => Array.from(w)[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <div className="by">
      <span className="avatar" aria-hidden="true">
        {initials || "?"}
      </span>
      <div>
        <b>
          <bdi>{name}</bdi>
        </b>
      </div>
    </div>
  );
}

type Row = ThreadComment & { replies: ThreadComment[] };
/** Server-rendered thread (guest-safe); CommentTools adds the member layer per comment. */
export function Thread({ rows }: { rows: Row[] }) {
  return rows.map((row, i) => (
    <article
      className="stack snug divide"
      key={row.id ?? i}
      id={row.id ? "comment-" + row.id : undefined}
    >
      <By name={row.by} />
      <p className="eb-prose" dir="auto">
        {row.content}
      </p>
      {row.id && <CommentTools id={row.id} votes={row.votes} root />}
      {row.replies.map((child, j) => (
        <div
          className="stack snug eb-nested"
          key={child.id ?? j}
          id={child.id ? "comment-" + child.id : undefined}
        >
          <By name={child.by} />
          <p className="eb-prose" dir="auto">
            {child.content}
          </p>
          {child.id && (
            <CommentTools id={child.id} votes={child.votes} root={false} />
          )}
        </div>
      ))}
    </article>
  ));
}

export async function DiscussionPage({
  postId,
  from,
}: {
  postId: string;
  from: "direct" | "feed";
}) {
  const model = await discussion(postId);
  const self = (from === "feed" ? "/feed/" : "/posts/") + postId;
  if (model.kind !== "ok")
    return (
      <Site>
        <section className="stack card" aria-labelledby="unavailable">
          <Icon name="circle-alert" />
          <h1 id="unavailable">Post unavailable</h1>
          <p>{reasons[model.kind]}</p>
          <a className="action" href={self}>
            Try again
          </a>
        </section>
      </Site>
    );
  const { post, comments } = model;
  const total =
    comments.kind === "ok"
      ? comments.value.reduce((n, c) => n + 1 + c.replies.length, 0)
      : null;
  return (
    <Site>
      <div className="layout">
        <div className="stack airy">
          {from === "feed" && (
            <div className="between">
              <Link className="action" href="/home">
                <Icon name="arrow-left" />
                Back to feed
              </Link>
            </div>
          )}
          <article
            className="stack card"
            id="question"
            aria-labelledby="post-title"
          >
            {from === "direct" && <span className="mono upper">Community</span>}
            <By name={post.by} />
            <h1 id="post-title" dir="auto">
              {post.title}
            </h1>
            <p className="eb-prose" dir="auto">
              {post.content}
            </p>
            <PostActions
              postId={postId}
              votes={post.votes}
              replies={total}
              self={self}
              shareUrl={canonical(postId)}
            />
          </article>
          <section className="stack card" aria-labelledby="replies">
            <h2 id="replies">Replies</h2>
            <CommentScope parent={{ kind: "post", id: postId }} self={self}>
              {comments.kind !== "ok" ? (
                <p>
                  Replies are unavailable.{" "}
                  <a className="action" href={self + "#replies"}>
                    Try again
                  </a>
                </p>
              ) : !total ? (
                <p className="muted">No replies yet.</p>
              ) : (
                <Thread rows={comments.value} />
              )}
              <ReplyForm postId={postId} self={self} />
            </CommentScope>
          </section>
        </div>
        <CommunityAside related={["similar-posts"]} id={postId} />
      </div>
    </Site>
  );
}

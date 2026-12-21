import type { Metadata } from "next";
import { discussion } from "@/server/public-content/discussion";
import { trustedOrigin } from "@/contracts/origin";
import { Icon } from "@/design-system/identity";
import { Site } from "../site";
import { CommunityAside } from "./aside";
import { PostActions, ReplyForm, Unavailable } from "./post-actions";
import { CommentScope } from "../comments";
import { Byline } from "./post-card";
import { BackLink } from "./back-link";
import { Thread } from "./thread";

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
  const rows = comments.kind === "ok" ? comments.value : null;
  const total = rows
    ? rows.reduce((n, c) => n + 1 + c.replies.length, 0)
    : null;
  const parent = { kind: "post", id: postId } as const;
  return (
    <Site>
      <div className="layout">
        <div className="stack airy">
          <div className="between">
            <BackLink
              fallback="/home"
              label={from === "feed" ? "Back to feed" : "Back"}
            />
          </div>
          <CommentScope parent={parent} self={self} served={rows}>
            <Unavailable kind="post" id={postId} noun="post">
              <article
                className="stack card"
                id="question"
                aria-labelledby="post-title"
              >
                {from === "direct" && (
                  <span className="mono upper">Community</span>
                )}
                <Byline post={post} />
                <h1 id="post-title" dir="auto">
                  {post.title}
                </h1>
                <p className="eb-prose" dir="auto">
                  {post.content}
                </p>
                {post.tags.length > 0 && (
                  <ul className="chips" aria-label="Topics">
                    {post.tags.map((t) => (
                      <li className="chip" key={t} dir="auto">
                        {t}
                      </li>
                    ))}
                  </ul>
                )}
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
                <Thread
                  rows={rows}
                  empty="No replies yet."
                  retry={self + "#replies"}
                />
                <ReplyForm postId={postId} self={self} />
              </section>
            </Unavailable>
          </CommentScope>
        </div>
        <CommunityAside related={["similar-posts"]} id={postId} />
      </div>
    </Site>
  );
}

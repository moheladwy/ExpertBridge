import type { Metadata } from "next";
import { discussion } from "@/server/public-content/discussion";
import { trustedOrigin } from "@/contracts/origin";
import { Icon } from "@/design-system/identity";
import { Shell } from "@/features/shell";
import { Share } from "@/features/share";
export const dynamic = "force-dynamic";
type Props = { params: Promise<{ postId: string }> };
function canonical(id: string) {
  return trustedOrigin(process.env.SITE_ORIGIN) + "/posts/" + id;
}
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { postId } = await params;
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
  return (
    <div className="by">
      <span aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</span>
      <bdi>{name}</bdi>
    </div>
  );
}
export default async function Post({ params }: Props) {
  const { postId } = await params;
  const model = await discussion(postId);
  if (model.kind !== "ok")
    return (
      <main className="notice">
        <Icon name="circle-alert" />
        <h1>Post unavailable</h1>
        <p>{reasons[model.kind]}</p>
        <a href={"/posts/" + postId}>Try again</a>
      </main>
    );
  const { post, comments } = model;
  const total =
    comments.kind === "ok"
      ? comments.value.reduce((n, c) => n + 1 + c.replies.length, 0)
      : null;
  return (
    <Shell
      items={[
        { href: "#question", label: "Community" },
        { href: "#replies", label: "Replies" },
      ]}
    >
      <div className="reading">
        <article className="paper" id="question">
          <p className="kicker">Community</p>
          <By name={post.by} />
          <h1 dir="auto">{post.title}</h1>
          <p className="prose" dir="auto">
            {post.content}
          </p>
          <div className="engagement">
            <span>
              <Icon name="arrow-up" />
              {post.votes} net votes
            </span>
            <a href="#replies">
              <Icon name="message-square" />
              {total === null
                ? "Replies"
                : `${total} ${total === 1 ? "reply" : "replies"}`}
            </a>
            <Share url={canonical(postId)} />
          </div>
        </article>
        <section aria-labelledby="replies" className="paper">
          <h2 id="replies">Replies</h2>
          {comments.kind !== "ok" ? (
            <p>
              Replies are unavailable.{" "}
              <a href={"/posts/" + postId + "#replies"}>Try again</a>
            </p>
          ) : !total ? (
            <p>No replies yet.</p>
          ) : (
            comments.value.map((row, i) => (
              <article className="reply" key={i}>
                <By name={row.by} />
                <p className="prose" dir="auto">
                  {row.content}
                </p>
                {row.replies.map((child, j) => (
                  <div className="nested" key={j}>
                    <By name={child.by} />
                    <p className="prose" dir="auto">
                      {child.content}
                    </p>
                  </div>
                ))}
              </article>
            ))
          )}
        </section>
      </div>
    </Shell>
  );
}

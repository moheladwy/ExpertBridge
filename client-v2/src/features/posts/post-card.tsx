"use client";
import Link from "next/link";
import { Icon } from "@/design-system/identity";
import { withReturn } from "@/contracts/return-to";
import type { FeedPost, Media } from "@/contracts/post";
import { ShareTool } from "../share";

const minute = 60_000;
export function ago(iso: string | null, now = Date.now()) {
  if (!iso) return "";
  const d = Math.max(0, now - Date.parse(iso));
  if (d < minute) return "just now";
  if (d < 60 * minute) return `${Math.floor(d / minute)}m ago`;
  if (d < 24 * 60 * minute) return `${Math.floor(d / (60 * minute))}h ago`;
  if (d < 30 * 24 * 60 * minute)
    return `${Math.floor(d / (24 * 60 * minute))}d ago`;
  return new Date(iso).toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

/** Exact, accessible time behind a relative label. Relative text can differ after hydration. */
export function When({ iso, now }: { iso: string; now?: number }) {
  const exact = new Date(iso).toLocaleString("en", {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <time dateTime={iso} title={exact} suppressHydrationWarning>
      {ago(iso, now)}
      <span className="eb-visually-hidden" suppressHydrationWarning>
        {" "}
        ({exact})
      </span>
    </time>
  );
}

export function Byline({ post, now }: { post: FeedPost; now?: number }) {
  const meta = [post.author.jobTitle, ago(post.createdAt, now)]
    .filter(Boolean)
    .join("   ·   ");
  const avatar = (
    <span className="avatar" aria-hidden="true">
      {post.author.initials || "?"}
    </span>
  );
  return (
    <div className="by">
      {post.author.profileId ? (
        <Link className="avatar" href={"/profile/" + post.author.profileId}>
          <span aria-hidden="true">{post.author.initials || "?"}</span>
          <span className="eb-visually-hidden">{post.author.name} profile</span>
        </Link>
      ) : (
        avatar
      )}
      <div>
        <b>
          <bdi>{post.author.name}</bdi>
        </b>
        {meta && <small>{meta}</small>}
      </div>
    </div>
  );
}

export function PostTools({
  post,
  href,
  canVote,
  busy,
  onVote,
  shareUrl,
}: {
  post: FeedPost;
  href: string;
  canVote: boolean;
  busy: boolean;
  onVote: (direction: "up" | "down") => void;
  shareUrl: string;
}) {
  const net = post.upvotes - post.downvotes;
  return (
    <div className="posttool divide">
      {canVote ? (
        <>
          <button
            type="button"
            className={post.vote === "up" ? "tool on" : "tool"}
            aria-pressed={post.vote === "up"}
            aria-label={`Upvote, ${net} net votes`}
            disabled={busy}
            onClick={() => {
              onVote("up");
            }}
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
            onClick={() => {
              onVote("down");
            }}
          >
            <Icon name="arrow-down" />
          </button>
        </>
      ) : (
        <Link
          className="tool"
          href={withReturn("/login", href)}
          aria-label={`Sign in to vote, ${net} net votes`}
        >
          <Icon name="arrow-up" />
          {net}
        </Link>
      )}
      <Link className="tool" href={href + "#replies"}>
        <Icon name="message-square" />
        {post.replies} {post.replies === 1 ? "reply" : "replies"}
      </Link>
      <ShareTool url={shareUrl} title={post.title} />
    </div>
  );
}

export function MediaGallery({
  media,
  limit = 4,
}: {
  media: Media[];
  limit?: number;
}) {
  if (!media.length) return null;
  return (
    <div className="eb-media">
      {media.slice(0, limit).map((m) =>
        m.type.startsWith("video/") ? (
          <video
            key={m.url}
            src={m.url}
            controls
            preload="metadata"
            aria-label={m.name || "Attached video"}
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived media URLs cannot use the image optimizer
          <img
            key={m.url}
            src={m.url}
            alt={m.name || "Attached image"}
            loading="lazy"
            referrerPolicy="no-referrer"
          />
        ),
      )}
    </div>
  );
}

export function PostBody({ post }: { post: FeedPost }) {
  return (
    <>
      <MediaGallery media={post.media} />
      {post.tags.length > 0 && (
        <ul className="chips" aria-label="Topics">
          {post.tags.map((t) => (
            <li className="chip" key={t}>
              {t}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function PostCard({
  post,
  canVote,
  busy,
  onVote,
  now,
}: {
  post: FeedPost;
  canVote: boolean;
  busy: boolean;
  onVote: (direction: "up" | "down") => void;
  now?: number;
}) {
  const href = "/feed/" + post.id;
  return (
    <article className="stack card" aria-labelledby={"post-" + post.id}>
      <Byline post={post} now={now} />
      <h2 className="eb-h3" id={"post-" + post.id}>
        <Link className="titleBtn" href={href} dir="auto">
          {post.title}
        </Link>
      </h2>
      <p dir="auto" className="eb-clamp">
        {post.content}
      </p>
      <PostBody post={post} />
      <PostTools
        post={post}
        href={href}
        canVote={canVote}
        busy={busy}
        onVote={onVote}
        shareUrl={"/posts/" + post.id}
      />
    </article>
  );
}

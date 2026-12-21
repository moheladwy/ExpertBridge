"use client";
import Link from "next/link";
import { Icon } from "@/design-system/identity";
import { withReturn } from "@/contracts/return-to";
import type { ReactNode } from "react";
import type { FeedPost, Media } from "@/contracts/post";
import { ShareTool } from "../share";
import { OwnerTools } from "./owner-tools";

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

type Byl = {
  author: {
    name: string;
    initials?: string;
    profileId: string | null;
    jobTitle: string;
    handle?: string | null;
  };
  createdAt: string | null;
  editedAt?: string | null;
};
function initialsOf(name: string) {
  return name
    .split(/\s+/)
    .map((w) => Array.from(w)[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}
/** Author link, handle, role and exact created/edited times for posts, jobs and comments. */
export function Byline({
  post,
  now,
  role,
}: {
  post: Byl;
  now?: number;
  role?: string;
}) {
  const { author } = post;
  const initials = author.initials || initialsOf(author.name) || "?";
  const profile = author.profileId ? "/profile/" + author.profileId : null;
  const facts = [role, author.handle && "@" + author.handle, author.jobTitle]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="by">
      {profile ? (
        <Link
          className="avatar"
          href={profile}
          tabIndex={-1}
          aria-hidden="true"
        >
          {initials}
        </Link>
      ) : (
        <span className="avatar" aria-hidden="true">
          {initials}
        </span>
      )}
      <div>
        <b>
          {profile ? (
            <Link href={profile}>
              <bdi>{author.name}</bdi>
            </Link>
          ) : (
            <bdi>{author.name}</bdi>
          )}
        </b>
        {(facts || post.createdAt) && (
          <small>
            {facts && <bdi>{facts}</bdi>}
            {facts && post.createdAt && "   ·   "}
            {post.createdAt && <When iso={post.createdAt} now={now} />}
            {post.editedAt && (
              <>
                {" · "}
                <span>
                  edited <When iso={post.editedAt} now={now} />
                </span>
              </>
            )}
          </small>
        )}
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
  extra,
}: {
  post: FeedPost;
  href: string;
  canVote: boolean;
  busy: boolean;
  onVote: (direction: "up" | "down") => void;
  shareUrl: string;
  extra?: ReactNode;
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
      {extra}
    </div>
  );
}

/** Every accepted attachment is shown and has its own link: nothing past the first few is lost. */
export function MediaGallery({ media }: { media: Media[]; limit?: number }) {
  if (!media.length) return null;
  return (
    <ul className="eb-media" aria-label={`Attachments (${media.length})`}>
      {media.map((m, i) => (
        <li key={m.url} className="stack snug">
          {m.type.startsWith("video/") ? (
            <video
              src={m.url}
              controls
              preload="metadata"
              aria-label={m.name || "Attached video"}
            />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- signed, short-lived media URLs cannot use the image optimizer
            <img
              src={m.url}
              alt={m.name || "Attached image"}
              loading="lazy"
              referrerPolicy="no-referrer"
            />
          )}
          <a
            className="small"
            href={m.url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            Open {m.type.startsWith("video/") ? "video" : "image"} {i + 1} of{" "}
            {media.length}
          </a>
        </li>
      ))}
    </ul>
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

/**
 * The shared question card for feeds and search: author link and times, every topic, inline
 * votes for members, discussion link with count, share, and owner edit/delete in place.
 */
export function PostCard({
  post,
  canVote,
  busy,
  onVote,
  now,
  remove,
  href = "/feed/" + post.id,
}: {
  post: FeedPost;
  canVote: boolean;
  busy: boolean;
  onVote: (direction: "up" | "down") => void;
  now?: number;
  /** Present only for the post's owner. */
  remove?: () => Promise<void>;
  /** The discussion route: the feed alias in the feed, the canonical one elsewhere. */
  href?: string;
}) {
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
        extra={
          remove && (
            <OwnerTools
              noun="question"
              edit={`/posts/${post.id}/edit`}
              remove={remove}
            />
          )
        }
      />
    </article>
  );
}

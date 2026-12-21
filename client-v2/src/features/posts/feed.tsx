"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  applyVote,
  feedOrders,
  mergePosts,
  orderPosts,
  type FeedOrder,
  type FeedPost,
} from "@/contracts/post";
import { trustedOrigin } from "@/contracts/origin";
import { withReturn } from "@/contracts/return-to";
import type { Cursor } from "@/browser/posts";
import { useAccess } from "../access";
import { PostCard } from "./post-card";

type Warm = {
  posts: FeedPost[];
  cursor: Cursor | null;
  order: FeedOrder;
  scroll: number;
  at: number;
};
// Survives client navigation only; one entry per viewer so accounts never share a feed.
const warm = new Map<string, Warm>();
const warmFor = 5 * 60_000;
export function forgetFeeds() {
  warm.clear();
}

export function Feed() {
  const access = useAccess();
  const viewer =
    access.kind === "ready"
      ? access.session.uid
      : access.kind === "checking"
        ? null
        : "guest";
  if (!viewer)
    return (
      <div className="stack airy">
        <div className="headingline">
          <h1>Community</h1>
        </div>
        <p role="status" className="muted">
          Loading questions…
        </p>
      </div>
    );
  return <FeedList key={viewer} viewer={viewer} />;
}

function FeedList({ viewer }: { viewer: string }) {
  const access = useAccess();
  const session = access.kind === "ready" ? access.session : null;
  const api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
  // Restore the list and position after back navigation instead of refetching page one.
  const [saved] = useState(() => {
    const w = warm.get(viewer);
    return w && Date.now() - w.at < warmFor ? w : null;
  });
  const [posts, setPosts] = useState<FeedPost[]>(saved?.posts ?? []);
  const [cursor, setCursor] = useState<Cursor | null>(saved?.cursor ?? null);
  const [order, setOrder] = useState<FeedOrder>(saved?.order ?? "Recommended");
  const [state, setState] = useState<"idle" | "loading" | "error" | "done">(
    saved ? (saved.cursor ? "idle" : "done") : "loading",
  );
  const [voting, setVoting] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const live = useRef(0);
  const snapshot = useRef({ posts, cursor, order });
  useEffect(() => {
    snapshot.current = { posts, cursor, order };
  });

  const load = useCallback(
    async (from: Cursor | null, reset: boolean) => {
      const run = ++live.current;
      try {
        const { loadFeed, firstCursor } = await import("@/browser/posts");
        const page = await loadFeed(session, api, from ?? firstCursor);
        if (run !== live.current) return;
        setPosts((now) => (reset ? page.posts : mergePosts(now, page.posts)));
        setCursor(page.cursor);
        setState(page.cursor ? "idle" : "done");
      } catch {
        if (run === live.current) setState("error");
      }
    },
    [session, api],
  );
  const more = (from: Cursor | null, reset: boolean) => {
    setState("loading");
    void load(from, reset);
  };

  useEffect(() => {
    const runs = live;
    const frame = requestAnimationFrame(() => {
      if (saved) window.scrollTo(0, saved.scroll);
      else void load(null, true);
    });
    return () => {
      cancelAnimationFrame(frame);
      runs.current++;
      const now = snapshot.current;
      if (now.posts.length)
        warm.set(viewer, { ...now, scroll: window.scrollY, at: Date.now() });
    };
  }, [viewer, load, saved]);

  async function vote(post: FeedPost, direction: "up" | "down") {
    if (!session || voting) return;
    setVoting(post.id);
    setNotice("");
    const before = post;
    setPosts((now) =>
      now.map((p) => (p.id === post.id ? applyVote(p, direction) : p)),
    );
    try {
      const { vote } = await import("@/browser/posts");
      const fresh = await vote(session, api, post.id, direction);
      setPosts((now) => now.map((p) => (p.id === fresh.id ? fresh : p)));
    } catch (error) {
      setPosts((now) => now.map((p) => (p.id === before.id ? before : p)));
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      setNotice(
        error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable,
      );
    } finally {
      setVoting(null);
    }
  }

  const shown = orderPosts(posts, order);
  const ask =
    access.kind === "ready"
      ? "/posts/create"
      : withReturn("/login", "/posts/create");
  return (
    <div className="stack airy">
      <div className="headingline">
        <h1>Community</h1>
        <Link className="btn" href={ask}>
          <Icon name="plus" />
          Ask a question
        </Link>
      </div>
      <div className="tabs" role="group" aria-label="Sort questions">
        {feedOrders.map((o) => (
          <button
            key={o}
            type="button"
            className={o === order ? "tab selected" : "tab"}
            aria-pressed={o === order}
            onClick={() => {
              setOrder(o);
            }}
          >
            {o}
          </button>
        ))}
      </div>
      {order !== "Recommended" && posts.length > 0 && (
        <p className="small muted">
          Sorted among the {posts.length} questions loaded so far.
        </p>
      )}
      <p role="alert" className={notice ? "alert" : undefined}>
        {notice}
      </p>
      {shown.map((post) => (
        <PostCard
          key={post.id}
          post={post}
          canVote={Boolean(session)}
          busy={voting === post.id}
          onVote={(d) => void vote(post, d)}
        />
      ))}
      <div role="status" aria-live="polite" className="stack">
        {state === "loading" ? (
          <p className="muted">Loading questions…</p>
        ) : state === "error" ? (
          <div className="stack card">
            <p>Questions could not load.</p>
            <button
              type="button"
              className="btn outline"
              onClick={() => {
                more(posts.length ? cursor : null, !posts.length);
              }}
            >
              Try again
            </button>
          </div>
        ) : state === "done" && posts.length === 0 ? (
          <div className="stack card">
            <p>No questions yet. Be the first to ask.</p>
          </div>
        ) : state === "done" ? (
          <p className="small muted">You’re all caught up.</p>
        ) : null}
      </div>
      {state === "idle" && cursor && (
        <button
          type="button"
          className="btn outline"
          onClick={() => {
            more(cursor, false);
          }}
        >
          Show more questions
        </button>
      )}
    </div>
  );
}

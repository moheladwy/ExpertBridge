"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  feedOrders,
  orderPosts,
  type FeedOrder,
  type FeedPost,
} from "@/contracts/post";
import { withReturn } from "@/contracts/return-to";
import type { EntityStore } from "@/browser/entity-store";
import { useAccess } from "../access";
import { useEntityStore, useStoreState, useViewer } from "../entities";
import { AutoPage, useWarmScroll } from "../paging";
import { PostCard } from "./post-card";
import { removePost, votePost } from "./mutations";
import { ProofNotice, useProven } from "../visibility";

export function Feed() {
  const store = useEntityStore();
  if (!store)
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
  // A new viewer generation gets a new store, so a list never outlives its account.
  return <FeedList key={store.id} store={store} />;
}

function FeedList({ store }: { store: EntityStore }) {
  const access = useAccess();
  const { session, api, member } = useViewer();
  const state = useStoreState(store);
  const feed = state.feeds.post;
  const proven = useProven("post", feed.ids);
  const [voting, setVoting] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const more = () =>
    void store.loadMore("post", async (cursor) => {
      const { loadFeed, firstCursor } = await import("@/browser/posts");
      const { visibilityMark, vouch } = await import("@/browser/visibility");
      const since = visibilityMark();
      const page = await loadFeed(session, api, cursor ?? firstCursor);
      // The post feed applies public visibility; rows restored later are re-proven (K5).
      vouch(
        "post",
        page.posts.map((p) => p.id),
        since,
      );
      return { rows: page.posts, cursor: page.cursor };
    });
  const first = useRef(more);
  useEffect(() => store.acquire("post"), [store]);
  useEffect(() => {
    // The first page is requested once per store; later pages follow the reader.
    if (!store.getState().feeds.post.started) first.current();
  }, [store]);
  useWarmScroll(
    feed.started && feed.ids.length ? feed.scroll : null,
    (y) => {
      store.setScroll("post", y);
    },
    !proven.pending,
  );

  async function vote(post: FeedPost, direction: "up" | "down") {
    if (!session || voting) return;
    setVoting(post.id);
    setNotice("");
    try {
      await votePost(store, session, api, post, direction);
    } catch (error) {
      const { describeFailure } = await import("@/browser/failures");
      setNotice(describeFailure(error));
    } finally {
      setVoting(null);
    }
  }

  const posts = feed.ids.flatMap((id) => {
    const p = state.post.get(id)?.value;
    return p && proven.has(id) ? [p] : [];
  });
  const order = feed.order as FeedOrder;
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
              store.setOrder("post", o);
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
          remove={
            member && session && post.author.profileId === member.profileId
              ? () => removePost(store, session, api, post.id)
              : undefined
          }
        />
      ))}
      {feed.cursor && (feed.status === "idle" || feed.status === "loading") && (
        // Stays in place while a page loads (automatic or manual); a second press joins the
        // same request instead of starting another.
        <button
          type="button"
          className="btn outline"
          aria-busy={feed.status === "loading" || undefined}
          onClick={more}
        >
          Show more questions
        </button>
      )}
      <div role="status" aria-live="polite" className="stack">
        {feed.status === "loading" || proven.pending ? (
          <p className="muted">Loading questions…</p>
        ) : feed.status === "error" ? (
          <div className="stack card">
            <p>Questions could not load.</p>
            <button type="button" className="btn outline" onClick={more}>
              Try again
            </button>
          </div>
        ) : feed.status === "done" && posts.length === 0 ? (
          <div className="stack card">
            <p>No questions yet. Be the first to ask.</p>
          </div>
        ) : feed.status === "done" ? (
          <p className="small muted">You’re all caught up.</p>
        ) : null}
      </div>
      <ProofNotice proven={proven} one="question" many="questions" />
      <AutoPage
        enabled={feed.status === "idle" && posts.length > 0}
        onVisible={more}
      />
    </div>
  );
}

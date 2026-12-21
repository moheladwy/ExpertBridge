"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  formatMoney,
  jobOrders,
  orderJobs,
  type JobOrder,
  type JobPosting,
} from "@/contracts/job";
import { withReturn } from "@/contracts/return-to";
import type { EntityStore } from "@/browser/entity-store";
import { useAccess } from "../access";
import { present, useEntityStore, useStoreState, useViewer } from "../entities";
import { AutoPage, useWarmScroll } from "../paging";
import { Byline } from "../posts/post-card";
import { OwnerTools } from "../posts/owner-tools";
import { useCardActions } from "../posts/mutations";
import { ShareTool } from "../share";
import { ProofNotice, proofPage, useProven } from "../visibility";

/** Rows revealed per viewer store, so a list restored on Back shows as many as before. */
const revealed = new WeakMap<EntityStore, number>();

/**
 * Forget a job everywhere this viewer has it (#461), or start the warm list over after a
 * create or edit. The store is the one the editor was opened with, so a write that finishes
 * after the session changed reaches no other viewer. A removed ID never comes back from a page
 * that was already in flight.
 */
export function forgetJobs(store: EntityStore | null, removedId?: string) {
  if (!store) return;
  if (removedId) store.remove("job", removedId);
  else store.reset("job");
}

/** Shared job card: budget and area, author and times, topics, votes, questions, share, owner tools. */
export function JobCard({
  job,
  canVote,
  busy,
  onVote,
  remove,
  href = "/jobs/" + job.id,
}: {
  job: JobPosting;
  canVote: boolean;
  busy: boolean;
  onVote: (direction: "up" | "down") => void;
  remove?: () => Promise<void>;
  /** The detail route: the feed alias in the jobs list, the canonical one elsewhere. */
  href?: string;
}) {
  const net = job.upvotes - job.downvotes;
  return (
    <article className="stack card" aria-labelledby={"job-" + job.id}>
      <div className="between">
        <span className="small muted">
          <Icon name="map-pin" /> <bdi>{job.area}</bdi>
        </span>
        <b className="mono">{formatMoney(job.budget)}</b>
      </div>
      <h2 className="eb-h3" id={"job-" + job.id}>
        <Link className="titleBtn" href={href} dir="auto">
          {job.title}
        </Link>
      </h2>
      <Byline post={job} role="Hirer" />
      <p dir="auto" className="eb-clamp">
        {job.content}
      </p>
      {job.tags.length > 0 && (
        <ul className="chips" aria-label="Topics">
          {job.tags.map((t) => (
            <li className="chip" key={t} dir="auto">
              {t}
            </li>
          ))}
        </ul>
      )}
      {job.applied && (
        <p className="note small">
          <Icon name="check" /> You applied for this job.
        </p>
      )}
      <div className="posttool divide">
        {canVote ? (
          <>
            <button
              type="button"
              className={job.vote === "up" ? "tool on" : "tool"}
              aria-pressed={job.vote === "up"}
              aria-label={`Upvote job, ${net} net votes`}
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
              className={job.vote === "down" ? "ico on" : "ico"}
              aria-pressed={job.vote === "down"}
              aria-label="Downvote job"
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
        <Link className="tool" href={href + "#questions"}>
          <Icon name="message-square" />
          {job.comments} {job.comments === 1 ? "question" : "questions"}
        </Link>
        <ShareTool url={"/job/" + job.id} title={job.title} />
        <Link
          className="action"
          href={href}
          aria-label={"View job: " + job.title}
        >
          View job
        </Link>
        {remove && (
          <OwnerTools
            noun="job"
            edit={`/job-postings/${job.id}/edit`}
            remove={remove}
          />
        )}
      </div>
    </article>
  );
}

export function JobsFeed() {
  const store = useEntityStore();
  if (!store)
    return (
      <div className="stack airy">
        <div className="headingline">
          <h1>Find work</h1>
        </div>
        <p role="status" className="muted">
          Loading jobs…
        </p>
      </div>
    );
  return <JobsList key={store.id} store={store} />;
}

function JobsList({ store }: { store: EntityStore }) {
  const access = useAccess();
  const { session, api } = useViewer();
  const state = useStoreState(store);
  const feed = state.feeds.job;
  const cards = useCardActions(store);
  // Rows revealed so far: a page at a time, and as many as before when the list is restored.
  const [shown, setShown] = useState(() =>
    Math.max(proofPage, revealed.get(store) ?? 0),
  );
  useEffect(() => {
    revealed.set(store, shown);
  }, [store, shown]);
  // The job feed is broader than public visibility (#413 K5): show only jobs proven for this
  // mount, in feed order; only the revealed rows and a short lookahead are checked (§4).
  const proven = useProven("job", feed.ids, { show: shown });
  const load = () =>
    void store.loadMore("job", async (cursor) => {
      const { loadJobs } = await import("@/browser/jobs");
      const { firstCursor } = await import("@/browser/posts");
      const page = await loadJobs(session, api, cursor ?? firstCursor);
      return { rows: page.jobs, cursor: page.cursor };
    });
  const loaded = feed.ids.length;
  const more = () => {
    const next = Math.min(
      shown + proofPage,
      loaded + (feed.cursor ? proofPage : 0),
    );
    setShown(Math.max(shown, next));
    if (next > loaded && feed.cursor) load();
  };
  const first = useRef(load);
  useEffect(() => store.acquire("job"), [store]);
  useEffect(() => {
    // The first page is requested once per store; later pages follow the reader.
    if (!store.getState().feeds.job.started) first.current();
  }, [store]);
  useWarmScroll(
    feed.started && feed.ids.length ? feed.scroll : null,
    (y) => {
      store.setScroll("job", y);
    },
    !proven.pending,
  );
  const jobs = present(state, "job", proven.visible);
  const order = feed.order as JobOrder;
  const hidden = shown < loaded;
  // "Every open job" only when every loaded row was revealed and answered (§4).
  const settled = feed.status === "done" && !hidden && !proven.pending;
  const post =
    access.kind === "ready"
      ? "/job-postings/create"
      : withReturn("/login", "/job-postings/create");
  return (
    <div className="stack airy">
      <div className="headingline">
        <h1>Find work</h1>
        <Link className="btn" href={post}>
          <Icon name="plus" />
          Post a job
        </Link>
      </div>
      <div className="tabs" role="group" aria-label="Sort jobs">
        {jobOrders.map((o) => (
          <button
            key={o}
            type="button"
            className={o === order ? "tab selected" : "tab"}
            aria-pressed={o === order}
            onClick={() => {
              store.setOrder("job", o);
            }}
          >
            {o}
          </button>
        ))}
      </div>
      <p role="alert" className={cards.notice ? "alert" : undefined}>
        {cards.notice}
      </p>
      {orderJobs(jobs, order).map((job) => (
        <JobCard
          key={job.id}
          job={job}
          canVote={cards.canVote}
          busy={cards.voting === job.id}
          onVote={(d) => {
            cards.vote(job, d);
          }}
          remove={cards.remove(job)}
        />
      ))}
      {(hidden ||
        (feed.cursor &&
          (feed.status === "idle" || feed.status === "loading"))) && (
        // Stays in place while a page loads or is checked (automatic or manual); a second press
        // joins the same request instead of starting another.
        <button
          type="button"
          className="btn outline"
          aria-busy={feed.status === "loading" || proven.pending || undefined}
          onClick={more}
        >
          Show more jobs
        </button>
      )}
      <div role="status" aria-live="polite" className="stack">
        {feed.status === "loading" || proven.pending ? (
          <p className="muted">Loading jobs…</p>
        ) : feed.status === "error" ? (
          <div className="stack card">
            <p>Jobs could not load.</p>
            <button type="button" className="btn outline" onClick={load}>
              Try again
            </button>
          </div>
        ) : !settled || proven.unknown > 0 ? null : jobs.length === 0 ? (
          <div className="stack card">
            <p>No open jobs yet.</p>
          </div>
        ) : (
          <p className="small muted">You’ve seen every open job.</p>
        )}
      </div>
      <ProofNotice proven={proven} one="job" many="jobs" />
      <AutoPage
        enabled={
          !proven.pending &&
          jobs.length > 0 &&
          (hidden || (feed.status === "idle" && !!feed.cursor))
        }
        onVisible={more}
      />
    </div>
  );
}

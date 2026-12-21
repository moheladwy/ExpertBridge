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
import { currentEntityStore, type EntityStore } from "@/browser/entity-store";
import { useAccess } from "../access";
import { useEntityStore, useStoreState, useViewer } from "../entities";
import { AutoPage, useWarmScroll } from "../paging";
import { Byline } from "../posts/post-card";
import { OwnerTools } from "../posts/owner-tools";
import { removeJobPosting, voteJobPosting } from "../posts/mutations";
import { ShareTool } from "../share";
import { ProofNotice, useProven } from "../visibility";

/**
 * Forget a job everywhere this viewer has it (#461), or start the warm list over after a
 * create or edit. A removed ID never comes back from a page that was already in flight.
 */
export function forgetJobs(removedId?: string) {
  const store = currentEntityStore();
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
}: {
  job: JobPosting;
  canVote: boolean;
  busy: boolean;
  onVote: (direction: "up" | "down") => void;
  remove?: () => Promise<void>;
}) {
  const href = "/jobs/" + job.id;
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
  const { session, api, member } = useViewer();
  const state = useStoreState(store);
  const feed = state.feeds.job;
  // The job feed is broader than public visibility (#413 K5): show only proven jobs.
  const proven = useProven("job", feed.ids);
  const [voting, setVoting] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const more = () =>
    void store.loadMore("job", async (cursor) => {
      const { loadJobs } = await import("@/browser/jobs");
      const { firstCursor } = await import("@/browser/posts");
      const page = await loadJobs(session, api, cursor ?? firstCursor);
      return { rows: page.jobs, cursor: page.cursor };
    });
  const first = useRef(more);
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
  async function vote(job: JobPosting, direction: "up" | "down") {
    if (!session || voting) return;
    setVoting(job.id);
    setNotice("");
    try {
      await voteJobPosting(store, session, api, job, direction);
    } catch (error) {
      const { describeFailure } = await import("@/browser/failures");
      setNotice(describeFailure(error));
    } finally {
      setVoting(null);
    }
  }
  const jobs = feed.ids.flatMap((id) => {
    const j = state.job.get(id)?.value;
    return j && proven.has(id) ? [j] : [];
  });
  const order = feed.order as JobOrder;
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
      <p role="alert" className={notice ? "alert" : undefined}>
        {notice}
      </p>
      {orderJobs(jobs, order).map((job) => (
        <JobCard
          key={job.id}
          job={job}
          canVote={Boolean(session)}
          busy={voting === job.id}
          onVote={(d) => void vote(job, d)}
          remove={
            member && session && job.author.profileId === member.profileId
              ? () => removeJobPosting(store, session, api, job.id)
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
          Show more jobs
        </button>
      )}
      <div role="status" aria-live="polite" className="stack">
        {feed.status === "loading" || proven.pending ? (
          <p className="muted">Loading jobs…</p>
        ) : feed.status === "error" ? (
          <div className="stack card">
            <p>Jobs could not load.</p>
            <button type="button" className="btn outline" onClick={more}>
              Try again
            </button>
          </div>
        ) : feed.status === "done" && jobs.length === 0 ? (
          <div className="stack card">
            <p>No open jobs yet.</p>
          </div>
        ) : feed.status === "done" ? (
          <p className="small muted">You’ve seen every open job.</p>
        ) : null}
      </div>
      <ProofNotice proven={proven} one="job" many="jobs" />
      <AutoPage
        enabled={feed.status === "idle" && jobs.length > 0}
        onVisible={more}
      />
    </div>
  );
}

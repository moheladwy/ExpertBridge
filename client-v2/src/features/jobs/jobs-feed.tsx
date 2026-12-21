"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  formatMoney,
  jobOrders,
  mergeJobs,
  orderJobs,
  type JobOrder,
  type JobPosting,
} from "@/contracts/job";
import { trustedOrigin } from "@/contracts/origin";
import { withReturn } from "@/contracts/return-to";
import type { Cursor } from "@/browser/posts";
import { useAccess } from "../access";
import { ago } from "../posts/post-card";

type Warm = {
  jobs: JobPosting[];
  cursor: Cursor | null;
  order: JobOrder;
  scroll: number;
  at: number;
};
const warm = new Map<string, Warm>();
const warmFor = 5 * 60_000;
/** Forget retained pages so a deleted or edited job never reappears from memory (#461). */
export function forgetJobs(removedId?: string) {
  if (!removedId) {
    warm.clear();
    return;
  }
  for (const [k, w] of warm)
    warm.set(k, { ...w, jobs: w.jobs.filter((j) => j.id !== removedId) });
}

export function JobsFeed() {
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
          <h1>Find work</h1>
        </div>
        <p role="status" className="muted">
          Loading jobs…
        </p>
      </div>
    );
  return <JobsList key={viewer} viewer={viewer} />;
}

function JobsList({ viewer }: { viewer: string }) {
  const access = useAccess();
  const session = access.kind === "ready" ? access.session : null;
  const api = trustedOrigin(process.env.NEXT_PUBLIC_API_URL);
  const [saved] = useState(() => {
    const w = warm.get(viewer);
    return w && Date.now() - w.at < warmFor ? w : null;
  });
  const [jobs, setJobs] = useState<JobPosting[]>(saved?.jobs ?? []);
  const [cursor, setCursor] = useState<Cursor | null>(saved?.cursor ?? null);
  const [order, setOrder] = useState<JobOrder>(saved?.order ?? "Recommended");
  const [state, setState] = useState<"idle" | "loading" | "error" | "done">(
    saved ? (saved.cursor ? "idle" : "done") : "loading",
  );
  const live = useRef(0);
  const snapshot = useRef({ jobs, cursor, order });
  useEffect(() => {
    snapshot.current = { jobs, cursor, order };
  });
  const load = useCallback(
    async (from: Cursor | null, reset: boolean) => {
      const run = ++live.current;
      try {
        const { loadJobs } = await import("@/browser/jobs");
        const { firstCursor } = await import("@/browser/posts");
        const page = await loadJobs(session, api, from ?? firstCursor);
        if (run !== live.current) return;
        setJobs((now) => (reset ? page.jobs : mergeJobs(now, page.jobs)));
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
      if (now.jobs.length)
        warm.set(viewer, { ...now, scroll: window.scrollY, at: Date.now() });
    };
  }, [viewer, load, saved]);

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
              setOrder(o);
            }}
          >
            {o}
          </button>
        ))}
      </div>
      {orderJobs(jobs, order).map((job) => (
        <article
          className="stack card"
          key={job.id}
          aria-labelledby={"job-" + job.id}
        >
          <div className="between">
            <span className="small muted">
              <Icon name="map-pin" /> <bdi>{job.area}</bdi>
            </span>
            <b className="mono">{formatMoney(job.budget)}</b>
          </div>
          <h2 className="eb-h3" id={"job-" + job.id}>
            <Link className="titleBtn" href={"/jobs/" + job.id} dir="auto">
              {job.title}
            </Link>
          </h2>
          <p dir="auto" className="eb-clamp">
            {job.content}
          </p>
          <div className="between divide">
            <small>
              <bdi>{job.author.name}</bdi>
              {job.createdAt ? " · " + ago(job.createdAt) : ""}
              {job.applied ? " · Applied" : ""}
            </small>
            <Link
              className="action"
              href={"/jobs/" + job.id}
              aria-label={"View job: " + job.title}
            >
              View job
            </Link>
          </div>
        </article>
      ))}
      <div role="status" aria-live="polite" className="stack">
        {state === "loading" ? (
          <p className="muted">Loading jobs…</p>
        ) : state === "error" ? (
          <div className="stack card">
            <p>Jobs could not load.</p>
            <button
              type="button"
              className="btn outline"
              onClick={() => {
                more(jobs.length ? cursor : null, !jobs.length);
              }}
            >
              Try again
            </button>
          </div>
        ) : state === "done" && jobs.length === 0 ? (
          <div className="stack card">
            <p>No open jobs yet.</p>
          </div>
        ) : state === "done" ? (
          <p className="small muted">You’ve seen every open job.</p>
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
          Show more jobs
        </button>
      )}
    </div>
  );
}

"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  formatMoney,
  type Application,
  type JobPosting,
} from "@/contracts/job";
import { MemberGate, type Member } from "../member-gate";
import { ago } from "../posts/post-card";

type State =
  | { kind: "loading" }
  | { kind: "ok"; job: JobPosting; rows: Application[] }
  | { kind: "denied" | "missing" | "error" };

function Review({ member, id }: { member: Member; id: string }) {
  const [state, set] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [hired, setHired] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const jobs = await import("@/browser/jobs");
      const job = await jobs.readJob(member.session, member.origin, id);
      // Only the hirer may see applicants; never request the list for anyone else.
      if (job.author.profileId !== member.profileId) {
        set({ kind: "denied" });
        return;
      }
      set({
        kind: "ok",
        job,
        rows: await jobs.applications(member.session, member.origin, id),
      });
    } catch (error) {
      const { ApiFailure } = await import("@/browser/api");
      const k = error instanceof ApiFailure ? error.kind : "unavailable";
      set({
        kind: k === "missing" ? "missing" : k === "denied" ? "denied" : "error",
      });
    }
  }, [member, id]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => void load());
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [load]);

  async function decide(app: Application, decision: "accept" | "reject") {
    setBusy(app.id);
    setMessage("");
    try {
      const jobs = await import("@/browser/jobs");
      await jobs.decideApplication(
        member.session,
        member.origin,
        app.id,
        decision,
      );
      if (decision === "accept") setHired(app.applicant.name);
      await load();
    } catch (error) {
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      // The latest state decides: reload so a stale row cannot be acted on twice.
      setMessage(
        error instanceof ApiFailure
          ? failureCopy[error.kind]
          : failureCopy.unavailable,
      );
      await load();
    } finally {
      setBusy(null);
    }
  }

  if (state.kind === "loading")
    return <p role="status">Loading applications…</p>;
  if (state.kind !== "ok")
    return (
      <section className="stack card">
        <p role="alert" className="alert">
          {state.kind === "denied"
            ? "Only the person who posted this job can review its applicants."
            : state.kind === "missing"
              ? "This job no longer exists."
              : "We could not load applications."}
        </p>
        <div className="actions">
          {state.kind === "error" && (
            <button type="button" className="btn" onClick={() => void load()}>
              Try again
            </button>
          )}
          <Link
            className="btn outline"
            href={state.kind === "missing" ? "/jobs" : "/job/" + id}
          >
            {state.kind === "missing" ? "Browse jobs" : "Back to job"}
          </Link>
        </div>
      </section>
    );
  const { job, rows } = state;
  return (
    <div className="layout">
      <div className="stack airy">
        <div className="between">
          <Link className="action" href={"/job/" + id}>
            <Icon name="arrow-left" />
            Back to job
          </Link>
        </div>
        <div className="headingline">
          <h1>Applications</h1>
        </div>
        {hired && (
          <p className="note" role="status">
            You hired {hired}.{" "}
            <Link className="action" href="/my-jobs">
              Open my jobs
            </Link>
          </p>
        )}
        <p role="alert" className={message ? "alert" : undefined}>
          {message}
        </p>
        {rows.length === 0 && (
          <p className="stack card muted">No applications yet.</p>
        )}
        {rows.map((app) => (
          <article
            className="stack card"
            key={app.id}
            aria-labelledby={"app-" + app.id}
          >
            <div className="between">
              <div className="by">
                <span className="avatar" aria-hidden="true">
                  {app.applicant.initials || "?"}
                </span>
                <div>
                  <b id={"app-" + app.id}>
                    <bdi>{app.applicant.name}</bdi>
                  </b>
                  <small>
                    {[
                      app.applicant.jobTitle,
                      app.appliedAt ? "Applied " + ago(app.appliedAt) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </div>
              </div>
              <span className="chip">{app.status}</span>
            </div>
            <b className="mono">{formatMoney(app.offeredCost)}</b>
            {app.coverLetter && (
              <p className="eb-prose" dir="auto">
                {app.coverLetter}
              </p>
            )}
            {app.status === "Pending" && (
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null}
                  onClick={() => void decide(app, "accept")}
                >
                  Hire {app.applicant.name.split(" ")[0]}
                </button>
                <button
                  type="button"
                  className="btn outline"
                  disabled={busy !== null}
                  onClick={() => void decide(app, "reject")}
                >
                  Reject application
                </button>
              </div>
            )}
            {app.status === "Hired" && app.jobId && (
              <Link className="action" href={"/my-jobs/" + app.jobId}>
                Open project
              </Link>
            )}
          </article>
        ))}
      </div>
      <aside className="stack airy">
        <section className="stack card">
          <span className="mono upper">Job posting</span>
          <Link className="topic" href={"/job/" + id}>
            {job.title}
          </Link>
          <small>
            <bdi>{job.area}</bdi> · {formatMoney(job.budget)}
          </small>
        </section>
        <section className="stack card">
          <h2 className="eb-h3">Review privately</h2>
          <p className="muted">
            Only the person who posted this job can review its applicants.
          </p>
        </section>
      </aside>
    </div>
  );
}

export function Applications({ id }: { id: string }) {
  return (
    <MemberGate title="Applications">
      {(member) => <Review member={member} id={id} />}
    </MemberGate>
  );
}

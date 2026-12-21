"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/design-system/identity";
import {
  applicationOrders,
  budgetDelta,
  formatMoney,
  orderApplications,
  type Application,
  type ApplicationOrder,
  type JobPosting,
} from "@/contracts/job";
import { MemberGate, type Member } from "../member-gate";
import { ago } from "../posts/post-card";

type State =
  | { kind: "loading" }
  | { kind: "ok"; job: JobPosting; rows: Application[] }
  | { kind: "denied" | "missing" | "error" };

const changed =
  "This application changed since the list loaded. Its latest status is shown.";

function Review({ member, id }: { member: Member; id: string }) {
  const router = useRouter();
  const [state, set] = useState<State>({ kind: "loading" });
  const [order, setOrder] = useState<ApplicationOrder>("Lowest bid");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  // One decision at a time, even for clicks that land before React re-renders.
  const deciding = useRef(false);
  // Only the newest read may replace the list; an older, slower read is discarded.
  const reads = useRef(0);

  const read = useCallback(async (): Promise<State> => {
    try {
      const jobs = await import("@/browser/jobs");
      const job = await jobs.readJob(member.session, member.origin, id);
      // Only the hirer may see applicants; never request the list for anyone else.
      if (job.author.profileId !== member.profileId) return { kind: "denied" };
      return {
        kind: "ok",
        job,
        rows: await jobs.applications(member.session, member.origin, id),
      };
    } catch (error) {
      const { ApiFailure } = await import("@/browser/api");
      const k = error instanceof ApiFailure ? error.kind : "unavailable";
      return {
        kind: k === "missing" ? "missing" : k === "denied" ? "denied" : "error",
      };
    }
  }, [member, id]);
  const load = useCallback(async () => {
    const mine = ++reads.current;
    const next = await read();
    if (mine === reads.current) set(next);
    return next;
  }, [read]);
  useEffect(() => {
    let live = true;
    const frame = requestAnimationFrame(() => {
      const mine = ++reads.current;
      void read().then((next) => {
        if (live && mine === reads.current) set(next);
      });
    });
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [read]);

  async function decide(app: Application, decision: "accept" | "reject") {
    if (deciding.current) return;
    deciding.current = true;
    setBusy(app.id);
    setConfirming(null);
    setMessage("");
    try {
      // Revalidate first: act only on a row the server still reports as pending.
      const fresh = await load();
      const row =
        fresh.kind === "ok" ? fresh.rows.find((r) => r.id === app.id) : null;
      if (!row || row.status !== "Pending") {
        setMessage(
          fresh.kind === "ok"
            ? changed
            : "We could not confirm this application. Try again.",
        );
        return;
      }
      const jobs = await import("@/browser/jobs");
      const { projectId } = await jobs.decideApplication(
        member.session,
        member.origin,
        app.id,
        decision,
      );
      if (decision === "accept" && projectId) {
        // Open exactly the project the API created for this hire.
        router.push("/my-jobs/" + projectId);
        return;
      }
      setMessage(
        decision === "accept"
          ? `You hired ${app.applicant.name}. Open the project from My jobs.`
          : `You rejected ${app.applicant.name}’s application.`,
      );
      await load();
    } catch (error) {
      const { failureCopy, ApiFailure } = await import("@/browser/api");
      setMessage(
        error instanceof ApiFailure
          ? error.kind === "conflict"
            ? changed
            : failureCopy[error.kind]
          : failureCopy.unavailable,
      );
      // The latest state decides: reload so a stale row cannot be acted on twice.
      await load();
    } finally {
      deciding.current = false;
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
        <p role="status" className={message ? "note" : undefined}>
          {message}
        </p>
        {rows.length > 1 && (
          <div className="tabs" role="group" aria-label="Sort applications">
            {applicationOrders.map((o) => (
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
        )}
        {rows.length === 0 && (
          <p className="stack card muted">No applications yet.</p>
        )}
        {orderApplications(rows, order).map((app) => (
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
                    {app.applicant.profileId ? (
                      <Link href={"/profile/" + app.applicant.profileId}>
                        <bdi>{app.applicant.name}</bdi>
                      </Link>
                    ) : (
                      <bdi>{app.applicant.name}</bdi>
                    )}
                  </b>
                  <small>
                    {[
                      app.applicant.jobTitle,
                      app.applicant.reputation !== null
                        ? `Reputation ${app.applicant.reputation}`
                        : "",
                      app.appliedAt ? "Applied " + ago(app.appliedAt) : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </div>
              </div>
              <span className="chip">
                {app.status === "Unknown" ? "Status unavailable" : app.status}
              </span>
            </div>
            <div className="row eb-meta">
              <b className="mono">{formatMoney(app.offeredCost)}</b>
              <span>{budgetDelta(app.offeredCost, job.budget)}</span>
            </div>
            {app.coverLetter && (
              <p className="eb-prose" dir="auto">
                {app.coverLetter}
              </p>
            )}
            {app.status === "Unknown" && (
              <p className="muted">
                We could not read this application’s status, so no decision is
                offered. Reload to check again.
              </p>
            )}
            {app.status === "Pending" && confirming !== app.id && (
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null}
                  aria-busy={busy === app.id || undefined}
                  onClick={() => void decide(app, "accept")}
                >
                  Hire {app.applicant.name.split(" ")[0]}
                </button>
                <button
                  type="button"
                  className="btn outline"
                  disabled={busy !== null}
                  onClick={() => {
                    setConfirming(app.id);
                  }}
                >
                  Reject application
                </button>
              </div>
            )}
            {app.status === "Pending" && confirming === app.id && (
              <div
                className="stack"
                role="group"
                aria-label={"Confirm rejecting " + app.applicant.name}
              >
                <p>
                  Reject <bdi>{app.applicant.name}</bdi>’s application? This
                  cannot be undone.
                </p>
                <div className="actions">
                  <button
                    type="button"
                    className="btn eb-danger"
                    disabled={busy !== null}
                    onClick={() => void decide(app, "reject")}
                  >
                    Reject
                  </button>
                  <button
                    type="button"
                    className="btn outline"
                    onClick={() => {
                      setConfirming(null);
                    }}
                  >
                    Keep application
                  </button>
                </div>
              </div>
            )}
            {app.status === "Hired" &&
              (app.jobAvailable && app.jobId ? (
                <Link className="action" href={"/my-jobs/" + app.jobId}>
                  Open project
                </Link>
              ) : (
                <p className="muted">This project is no longer available.</p>
              ))}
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
            <bdi>{job.area}</bdi> · Budget {formatMoney(job.budget)}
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

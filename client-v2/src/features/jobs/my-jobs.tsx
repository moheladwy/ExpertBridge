"use client";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  formatDay,
  formatMoney,
  paymentLabel,
  projectFolder,
  statusLabel,
  type ProjectFolder,
  type ProjectSummary,
} from "@/contracts/job";
import { MemberGate, type Member } from "../member-gate";

const folders = [
  {
    id: "active",
    label: "Active",
    empty: "No active projects. Accepted offers and hires appear here.",
  },
  { id: "completed", label: "Completed", empty: "No completed projects yet." },
  {
    id: "closed",
    label: "Declined or cancelled",
    empty: "No declined or cancelled projects.",
  },
] as const;

function List({ member }: { member: Member }) {
  const params = useSearchParams();
  const path = usePathname();
  const tab = params.get("tab");
  const folder: ProjectFolder =
    tab === "completed" ? "completed" : tab === "closed" ? "closed" : "active";
  const [state, set] = useState<
    | { kind: "loading" }
    | { kind: "ok"; rows: ProjectSummary[] }
    | { kind: "error" }
  >({
    kind: "loading",
  });
  const load = useCallback(async () => {
    try {
      const jobs = await import("@/browser/jobs");
      set({
        kind: "ok",
        rows: await jobs.myProjects(
          member.session,
          member.origin,
          member.profileId,
        ),
      });
    } catch {
      set({ kind: "error" });
    }
  }, [member]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => void load());
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [load]);
  const all = state.kind === "ok" ? state.rows : [];
  const rows = all.filter((r) => projectFolder(r.status) === folder);
  return (
    <div className="layout">
      <div className="stack airy">
        <div className="headingline">
          <h1>My jobs</h1>
        </div>
        <nav className="tabs" aria-label="Project folders">
          {folders.map(({ id: f, label }) => {
            const n = all.filter((r) => projectFolder(r.status) === f).length;
            return (
              <Link
                key={f}
                className={f === folder ? "tab selected" : "tab"}
                aria-current={f === folder ? "page" : undefined}
                href={f === "active" ? path : path + "?tab=" + f}
                replace
              >
                {label}
                {state.kind === "ok" && ` (${n})`}
              </Link>
            );
          })}
        </nav>
        {state.kind === "loading" ? (
          <p role="status" className="muted">
            Loading projects…
          </p>
        ) : state.kind === "error" ? (
          <div className="stack card">
            <p>Projects could not load.</p>
            <button
              type="button"
              className="btn outline"
              onClick={() => void load()}
            >
              Try again
            </button>
          </div>
        ) : rows.length === 0 ? (
          <p className="stack card muted">
            {folders.find((f) => f.id === folder)?.empty}
          </p>
        ) : (
          rows.map((p) => (
            <article
              className="stack card"
              key={p.id}
              aria-labelledby={"project-" + p.id}
            >
              <div className="between">
                <span className="chip">{statusLabel(p.status)}</span>
                <b className="mono">{formatMoney(p.actualCost)}</b>
              </div>
              <h2 className="eb-h3" id={"project-" + p.id} dir="auto">
                {p.title}
              </h2>
              <div className="by">
                <span className="avatar" aria-hidden="true">
                  {p.other.initials || "?"}
                </span>
                <div>
                  <b>
                    <bdi>{p.other.name}</bdi>
                  </b>
                  <small>
                    {p.role === "Hirer" ? "Worker" : "Hirer"} ·{" "}
                    <bdi>{p.area}</bdi>
                  </small>
                </div>
              </div>
              <small className="eb-meta">
                {[
                  "Payment: " + paymentLabel(p.paid),
                  p.startedAt
                    ? "Started " + formatDay(p.startedAt)
                    : "Not started yet",
                  p.endedAt ? "Ended " + formatDay(p.endedAt) : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
              <Link className="btn outline" href={"/my-jobs/" + p.id}>
                Open project
              </Link>
            </article>
          ))
        )}
      </div>
      <aside className="stack airy">
        <section className="stack card">
          <h2 className="eb-h3">Your workspace</h2>
          <p className="muted">
            Each project has its own conversation. Open a job to message the
            other person.
          </p>
          <Link className="btn outline" href="/offers">
            View offers
          </Link>
        </section>
      </aside>
    </div>
  );
}

export function MyJobs() {
  return (
    <MemberGate title="My jobs">
      {(member) => <List member={member} />}
    </MemberGate>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { jobListing } from "@/server/public-content/job";
import { trustedOrigin } from "@/contracts/origin";
import { formatMoney } from "@/contracts/job";
import { Icon } from "@/design-system/identity";
import { Site } from "../site";
import { CommunityAside } from "../posts/aside";
import { JobActions, QuestionForm } from "./job-actions";

export function jobCanonical(id: string) {
  return trustedOrigin(process.env.SITE_ORIGIN) + "/job/" + id;
}

/** C08 and C09 share one public document; /job/:id is canonical. */
export async function jobMetadata(id: string): Promise<Metadata> {
  const model = await jobListing(id);
  if (model.kind !== "ok") return { title: "Job unavailable · ExpertBridge" };
  const { title, content, area, budget } = model.job;
  const description = `${area} · ${formatMoney(budget)} · ${Array.from(content.replace(/\s+/gu, " ")).slice(0, 120).join("")}`;
  const url = jobCanonical(id);
  return {
    title: `${title} · ExpertBridge`,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "article",
      title,
      description,
      url,
      siteName: "ExpertBridge",
    },
  };
}

const reasons = {
  denied: "This job is restricted.",
  limited: "Too many requests. Wait a moment and try again.",
  offline: "Jobs are temporarily unavailable.",
  invalid: "We couldn’t read this job.",
};

function By({ name, meta }: { name: string; meta?: string }) {
  const initials = name
    .split(/\s+/)
    .map((w) => Array.from(w)[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <div className="by">
      <span className="avatar" aria-hidden="true">
        {initials || "?"}
      </span>
      <div>
        <b>
          <bdi>{name}</bdi>
        </b>
        {meta && <small>{meta}</small>}
      </div>
    </div>
  );
}

export async function JobPage({
  id,
  from,
}: {
  id: string;
  from: "direct" | "feed";
}) {
  const model = await jobListing(id);
  const self = (from === "feed" ? "/jobs/" : "/job/") + id;
  if (model.kind !== "ok")
    return (
      <Site>
        <section className="stack card" aria-labelledby="unavailable">
          <Icon name="circle-alert" />
          <h1 id="unavailable">Job unavailable</h1>
          <p>{reasons[model.kind]}</p>
          <a className="action" href={self}>
            Try again
          </a>
        </section>
      </Site>
    );
  const { job, comments } = model;
  return (
    <Site>
      <div className="layout">
        <div className="stack airy">
          <div className="between">
            <Link className="action" href="/jobs">
              <Icon name="arrow-left" />
              {from === "feed" ? "Back to jobs" : "Browse jobs"}
            </Link>
          </div>
          <article className="stack card" aria-labelledby="job-title">
            <By name={job.author.name} meta="Hirer" />
            <h1 id="job-title" dir="auto">
              {job.title}
            </h1>
            <div className="row eb-meta">
              <span>
                <Icon name="map-pin" />
                <bdi>{job.area}</bdi>
              </span>
              <b className="mono">{formatMoney(job.budget)}</b>
            </div>
            <p className="eb-prose" dir="auto">
              {job.content}
            </p>
            {job.tags.length > 0 && (
              <ul className="chips" aria-label="Topics">
                {job.tags.map((t) => (
                  <li className="chip" key={t}>
                    {t}
                  </li>
                ))}
              </ul>
            )}
            <JobActions id={id} self={self} />
          </article>
          <section className="stack card" aria-labelledby="questions">
            <h2 id="questions">Questions</h2>
            {comments.kind !== "ok" ? (
              <p>
                Questions are unavailable.{" "}
                <a className="action" href={self + "#questions"}>
                  Try again
                </a>
              </p>
            ) : comments.value.length === 0 ? (
              <p className="muted">No questions yet.</p>
            ) : (
              comments.value.map((row, i) => (
                <article className="stack snug divide" key={i}>
                  <By name={row.by} />
                  <p className="eb-prose" dir="auto">
                    {row.content}
                  </p>
                  {row.replies.map((child, j) => (
                    <div className="stack snug eb-nested" key={j}>
                      <By name={child.by} />
                      <p className="eb-prose" dir="auto">
                        {child.content}
                      </p>
                    </div>
                  ))}
                </article>
              ))
            )}
            <QuestionForm id={id} self={self} />
          </section>
        </div>
        <CommunityAside />
      </div>
    </Site>
  );
}

import { CommentScope } from "../comments";
import { Thread } from "../posts/thread";
import { Byline } from "../posts/post-card";
import { BackLink } from "../posts/back-link";
import { Unavailable } from "../posts/post-actions";
import { ShareTool } from "../share";
import type { Metadata } from "next";
import { jobListing } from "@/server/public-content/job";
import { trustedOrigin } from "@/contracts/origin";
import { formatMoney } from "@/contracts/job";
import { Icon } from "@/design-system/identity";
import { Site } from "../site";
import { CommunityAside } from "../posts/aside";
import { JobActions, QuestionForm, JobVotes } from "./job-actions";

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
  const rows = comments.kind === "ok" ? comments.value : null;
  const parent = { kind: "job", id } as const;
  return (
    <Site>
      <div className="layout">
        <div className="stack airy">
          <div className="between">
            <BackLink
              fallback="/jobs"
              label={from === "feed" ? "Back to jobs" : "Back"}
            />
          </div>
          <CommentScope parent={parent} self={self} served={rows}>
            <Unavailable kind="job" id={id} noun="job">
              <article className="stack card" aria-labelledby="job-title">
                <Byline post={job} role="Hirer" />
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
                      <li className="chip" key={t} dir="auto">
                        {t}
                      </li>
                    ))}
                  </ul>
                )}
                <JobVotes
                  id={id}
                  votes={job.upvotes - job.downvotes}
                  self={self}
                />
                <div className="posttool">
                  <ShareTool url={jobCanonical(id)} title={job.title} />
                </div>
                <JobActions id={id} self={self} />
              </article>
              <section className="stack card" aria-labelledby="questions">
                <h2 id="questions">Questions</h2>
                <Thread
                  rows={rows}
                  noun="Questions"
                  empty="No questions yet."
                  retry={self + "#questions"}
                />
                <QuestionForm id={id} self={self} />
              </section>
            </Unavailable>
          </CommentScope>
        </div>
        <CommunityAside related={["similar-jobs"]} id={id} />
      </div>
    </Site>
  );
}

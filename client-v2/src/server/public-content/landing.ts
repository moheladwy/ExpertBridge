import "server-only";
import { projectFeatured, projectJobs } from "@/contracts/landing";
import { projectComments } from "@/contracts/discussion";
import { readResource } from "./upstream";

/** Anonymous feed reads only; any failure hides the showcase section. */
const feed = <T>(kind: "post-feed" | "job-feed", project: (v: unknown) => T) =>
  readResource({ kind }, project).then((r) =>
    r.kind === "ok" ? r.value : null,
  );

type Showcase = {
  post: ReturnType<typeof projectFeatured> | null;
  jobs: ReturnType<typeof projectJobs>;
};

/**
 * The job feed is broader than public visibility (#413 J31, K5): a showcased job needs the same
 * affirmative answer as its document, the anonymous question read. The post feed already applies
 * visibility (PublicPosts).
 */
async function visibleJobs(jobs: ReturnType<typeof projectJobs>) {
  const checks = await Promise.all(
    jobs.map((job) =>
      readResource({ kind: "job-comments", id: job.id }, (data) =>
        projectComments(job.id, data, "jobPostingId"),
      ),
    ),
  );
  return jobs.filter((_, i) => checks[i].kind === "ok");
}

let flight: Promise<Showcase> | null = null;

/**
 * Anonymous showcase shared by every visitor. No result outlives its reads, so a revoked post or
 * job leaves the showcase on the next render (#413 K5); only overlapping renders share one set of
 * reads.
 */
export function showcase(): Promise<Showcase> {
  if (flight) return flight;
  const value: Promise<Showcase> = Promise.all([
    feed("post-feed", projectFeatured),
    feed("job-feed", projectJobs).then((jobs) =>
      jobs ? visibleJobs(jobs) : [],
    ),
  ])
    .then(([post, jobs]) => ({ post, jobs }))
    .finally(() => {
      if (flight === value) flight = null;
    });
  flight = value;
  return value;
}

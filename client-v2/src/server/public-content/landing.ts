import "server-only";
import {
  projectFeatured,
  projectJobs,
  type Featured,
  type OpenJob,
} from "@/contracts/landing";
import { projectComments } from "@/contracts/discussion";
import { readResource } from "./upstream";
import { documentToken } from "./visibility";

/** Anonymous feed reads only; any failure hides the showcase section. */
const feed = <T>(kind: "post-feed" | "job-feed", project: (v: unknown) => T) =>
  readResource({ kind }, project).then((r) =>
    r.kind === "ok" ? r.value : null,
  );

/**
 * Showcased rows plus the one-time token of this render's proof: the browser shows the first
 * mount of the token and proves the rows again when the router cache restores them (#413 L1).
 */
export type Proven<T> = { token: string; rows: T[] };

/**
 * The job feed is broader than public visibility (#413 J31, K5): a showcased job needs the same
 * affirmative answer as its document, the anonymous question read, validated the same way.
 */
async function visibleJobs(jobs: OpenJob[]) {
  const checks = await Promise.all(
    jobs.map(async (job) => {
      const result = await readResource(
        { kind: "job-comments", id: job.id },
        (data) => projectComments(job.id, data, "jobPostingId"),
      );
      return result.kind === "ok" ? [job] : [];
    }),
  );
  return checks.flat();
}

// No result outlives its reads, so a revoked post or job leaves the showcase on the next render
// (#413 K5); only overlapping renders share one set of reads.
let jobsFlight: Promise<OpenJob[]> | null = null;
let postFlight: Promise<Featured | null> | null = null;

function shared<T>(
  get: () => Promise<T> | null,
  set: (p: Promise<T> | null) => void,
  read: () => Promise<T>,
) {
  const now = get();
  if (now) return now;
  const value = read().finally(() => {
    if (get() === value) set(null);
  });
  set(value);
  return value;
}

const readJobs = () =>
  shared(
    () => jobsFlight,
    (p) => {
      jobsFlight = p;
    },
    () =>
      feed("job-feed", projectJobs).then((jobs) =>
        jobs ? visibleJobs(jobs) : [],
      ),
  );
const readPost = () =>
  shared(
    () => postFlight,
    (p) => {
      postFlight = p;
    },
    () => feed("post-feed", projectFeatured),
  );

/** Public open work for the community side column: the job feed only (no post feed read). */
export async function openWork(): Promise<Proven<OpenJob>> {
  return { token: documentToken(), rows: await readJobs() };
}

/** The landing showcase: one featured post and the open work, read in parallel. */
export async function showcase(): Promise<{
  post: Proven<Featured>;
  jobs: Proven<OpenJob>;
}> {
  const [post, jobs] = await Promise.all([readPost(), readJobs()]);
  return {
    // The post feed applies public visibility (PublicPosts), so its row is this render's proof.
    post: { token: documentToken(), rows: post ? [post] : [] },
    jobs: { token: documentToken(), rows: jobs },
  };
}

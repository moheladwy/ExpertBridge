import "server-only";
import { projectFeatured, projectJobs } from "@/contracts/landing";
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
let memo: { at: number; ttl: number; value: Promise<Showcase> } | null = null;

/**
 * Anonymous showcase shared by every visitor. POST feed reads bypass the fetch data cache, and the
 * side column appears on dynamic post and job documents, so this process keeps one result for five
 * minutes (thirty seconds after a failure) instead of two upstream reads per page view.
 */
export function showcase(now = Date.now()): Promise<Showcase> {
  if (memo && now - memo.at < memo.ttl) return memo.value;
  const value = Promise.all([
    feed("post-feed", projectFeatured),
    feed("job-feed", projectJobs),
  ]).then(([post, jobs]) => {
    if (memo?.value === value) memo.ttl = post && jobs ? 300_000 : 30_000;
    return { post, jobs: jobs ?? [] };
  });
  memo = { at: now, ttl: 300_000, value };
  return value;
}

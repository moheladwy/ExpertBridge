import "server-only";
import { trustedOrigin } from "@/contracts/origin";
import { projectFeatured, projectJobs } from "@/contracts/landing";

/** Anonymous feed reads only; any failure hides the showcase section. */
async function feed<T>(
  path: string,
  project: (v: unknown) => T,
): Promise<T | null> {
  try {
    const res = await fetch(trustedOrigin(process.env.SERVER_API_URL) + path, {
      method: "POST",
      credentials: "omit",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ pageSize: 6, page: 1 }),
      redirect: "error",
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return project(await res.json());
  } catch {
    return null;
  }
}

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
    feed("/api/posts/feed", projectFeatured),
    feed("/api/jobpostings/feed", projectJobs),
  ]).then(([post, jobs]) => {
    if (memo?.value === value) memo.ttl = post && jobs ? 300_000 : 30_000;
    return { post, jobs: jobs ?? [] };
  });
  memo = { at: now, ttl: 300_000, value };
  return value;
}

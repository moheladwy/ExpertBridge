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
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;
    return project(await res.json());
  } catch {
    return null;
  }
}

export async function showcase() {
  const [post, jobs] = await Promise.all([
    feed("/api/posts/feed", projectFeatured),
    feed("/api/jobpostings/feed", projectJobs),
  ]);
  return { post, jobs: jobs ?? [] };
}

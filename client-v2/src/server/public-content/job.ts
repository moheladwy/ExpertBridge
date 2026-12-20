import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { trustedOrigin } from "@/contracts/origin";
import { entityId } from "@/contracts/entity";
import { projectJobPosting, person } from "@/contracts/job";

async function get<T>(path: string, project: (input: unknown) => T) {
  try {
    const res = await fetch(trustedOrigin(process.env.SERVER_API_URL) + path, {
      cache: "no-store",
      credentials: "omit",
      headers: { Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 404) return { kind: "missing" } as const;
    if (res.status === 401 || res.status === 403)
      return { kind: "denied" } as const;
    if (res.status === 429) return { kind: "limited" } as const;
    if (!res.ok) return { kind: "offline" } as const;
    try {
      return { kind: "ok", value: project(await res.json()) } as const;
    } catch {
      return { kind: "invalid" } as const;
    }
  } catch {
    return { kind: "offline" } as const;
  }
}

function questions(id: string, value: unknown) {
  if (!Array.isArray(value)) throw Error("Invalid questions");
  const one = (input: unknown) => {
    const row =
      input && typeof input === "object"
        ? (input as Record<string, unknown>)
        : null;
    if (!row || row.jobPostingId !== id || typeof row.content !== "string")
      throw Error("Unexpected question");
    return { by: person(row.author).name, content: row.content.trim() };
  };
  return value.map((input) => {
    const replies = (input as Record<string, unknown>)?.replies ?? [];
    if (!Array.isArray(replies)) throw Error("Invalid replies");
    return { ...one(input), replies: replies.map(one) };
  });
}

/** Anonymous, visibility-checked read of one job posting and its public questions. */
export const jobListing = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  const path = "/api/jobpostings/" + id;
  const job = await get(path, (data) => {
    const j = projectJobPosting(data);
    if (j.id !== id) throw Error("Unexpected job");
    return j;
  });
  if (job.kind === "missing") notFound();
  if (job.kind !== "ok") return job;
  const comments = await get(`/api/jobPostings/${id}/comments`, (data) =>
    questions(id, data),
  );
  if (comments.kind === "missing") notFound();
  return { kind: "ok", job: job.value, comments } as const;
});

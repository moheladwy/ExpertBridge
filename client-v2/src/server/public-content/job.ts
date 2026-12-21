import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { projectJobPosting } from "@/contracts/job";
import { projectComments } from "@/contracts/discussion";
import { readResource } from "./upstream";

/** Anonymous, visibility-checked read of one job posting and its public questions. */
export const jobListing = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  const job = await readResource({ kind: "job", id }, (data) => {
    const j = projectJobPosting(data);
    if (j.id !== id) throw Error("Unexpected job");
    return j;
  });
  if (job.kind === "missing") notFound();
  if (job.kind !== "ok") return job;
  // The job read is broader than public visibility (backend issue, #413 J31); the question read
  // applies it. Only an affirmative answer exposes the job: denied, throttled, malformed or
  // unreachable checks withhold it.
  const comments = await readResource({ kind: "job-comments", id }, (data) =>
    projectComments(id, data, "jobPostingId"),
  );
  if (comments.kind === "missing") notFound();
  if (comments.kind !== "ok") return comments;
  return { kind: "ok", job: job.value, comments } as const;
});

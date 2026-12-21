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
  const comments = await readResource({ kind: "job-comments", id }, (data) =>
    projectComments(id, data, "jobPostingId"),
  );
  if (comments.kind === "missing") notFound();
  return { kind: "ok", job: job.value, comments } as const;
});

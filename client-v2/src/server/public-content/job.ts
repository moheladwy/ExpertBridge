import "server-only";
import { cache } from "react";
import { notFound } from "next/navigation";
import { entityId } from "@/contracts/entity";
import { projectJobPosting } from "@/contracts/job";
import { projectComments } from "@/contracts/discussion";
import { readResource } from "./upstream";
import { handedOff } from "./handoff";

/** Anonymous, visibility-checked read of one job posting and its public questions. */
export async function readJobListing(id: string) {
  // Both reads start together (one upstream round trip, not two); the decision is unchanged.
  const [job, comments] = await Promise.all([
    readResource({ kind: "job", id }, (data) => {
      const j = projectJobPosting(data);
      if (j.id !== id) throw Error("Unexpected job");
      return j;
    }),
    readResource({ kind: "job-comments", id }, (data) =>
      projectComments(id, data, "jobPostingId"),
    ),
  ]);
  if (job.kind !== "ok") return job;
  // The job read is broader than public visibility (backend issue #471); the question read
  // applies it. Only an affirmative answer exposes the job: denied, throttled, malformed or
  // unreachable checks withhold it.
  if (comments.kind !== "ok") return comments;
  return { kind: "ok", job: job.value, comments } as const;
}

export const jobListing = cache(async (id: string) => {
  if (!entityId(id)) notFound();
  const model = await handedOff("job", id, readJobListing);
  if (model.kind === "missing") notFound();
  return model;
});

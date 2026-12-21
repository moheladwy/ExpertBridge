import { entityId } from "../contracts/entity";
import {
  jobBody,
  listOf,
  parseMoney,
  projectApplication,
  projectJobPosting,
  projectJobsPage,
  projectOffer,
  projectSummary,
  validateApply,
  validateJob,
  type ApplyForm,
  type JobForm,
  type ProjectStatus,
} from "../contracts/job";
import { apiRequest, ApiFailure, json, requireOk, type Send } from "./api";
import { mediaBody } from "./storage";
import type { Cursor } from "./posts";
import type { Session } from "./session";

const segment = (value: string) => {
  if (!entityId(value)) throw new ApiFailure("missing");
  return encodeURIComponent(value);
};

export async function loadJobs(
  session: Session | null,
  api: string,
  cursor: Cursor,
  send?: Send,
) {
  const body: Record<string, unknown> = { pageSize: 10, page: cursor.page };
  if (cursor.after !== null) body.after = cursor.after;
  if (cursor.lastIdCursor) body.lastIdCursor = cursor.lastIdCursor;
  if (cursor.embedding) body.embedding = cursor.embedding;
  const page = projectJobsPage(
    await json(
      await apiRequest(session, api, "POST", "/api/jobpostings/feed", {
        body,
        send,
      }),
    ),
  );
  return {
    ...page,
    cursor: page.next ? { page: cursor.page + 1, ...page.next } : null,
  };
}

export async function readJob(
  session: Session | null,
  api: string,
  postingId: string,
  send?: Send,
) {
  const job = projectJobPosting(
    await json(
      await apiRequest(
        session,
        api,
        "GET",
        `/api/jobpostings/${segment(postingId)}`,
        { send },
      ),
    ),
  );
  if (job.id !== postingId) throw new ApiFailure("missing");
  return job;
}

export async function createJob(
  session: Session,
  api: string,
  form: JobForm,
  media: { key: string; type: string }[],
  send?: Send,
) {
  if (Object.keys(validateJob(form)).length) throw new ApiFailure("invalid");
  const list = mediaBody(media);
  const body = { ...jobBody(form), ...(list.length ? { media: list } : {}) };
  return projectJobPosting(
    await json(
      await apiRequest(session, api, "POST", "/api/jobpostings", {
        body,
        send,
      }),
    ),
  );
}

export async function editJob(
  session: Session,
  api: string,
  postingId: string,
  form: JobForm,
  send?: Send,
) {
  if (Object.keys(validateJob(form)).length) throw new ApiFailure("invalid");
  return projectJobPosting(
    await json(
      await apiRequest(
        session,
        api,
        "PATCH",
        `/api/jobpostings/${segment(postingId)}`,
        { body: jobBody(form), send },
      ),
    ),
  );
}

export async function deleteJob(
  session: Session,
  api: string,
  postingId: string,
  send?: Send,
) {
  const res = await apiRequest(
    session,
    api,
    "DELETE",
    `/api/jobpostings/${segment(postingId)}`,
    { send },
  );
  if (res.status === 404) return;
  requireOk(res);
}

export async function apply(
  session: Session,
  api: string,
  postingId: string,
  form: ApplyForm,
  send?: Send,
) {
  const offeredCost = parseMoney(form.offeredCost);
  if (offeredCost === null || Object.keys(validateApply(form)).length)
    throw new ApiFailure("invalid");
  const body = {
    jobPostingId: postingId,
    offeredCost,
    ...(form.coverLetter.trim()
      ? { coverLetter: form.coverLetter.trim() }
      : {}),
  };
  const res = await apiRequest(
    session,
    api,
    "POST",
    `/api/jobpostings/${segment(postingId)}/apply`,
    { body, send },
  );
  requireOk(res);
}

export async function applications(
  session: Session,
  api: string,
  postingId: string,
  send?: Send,
) {
  const rows = listOf(
    await json(
      await apiRequest(
        session,
        api,
        "GET",
        `/api/jobpostings/${segment(postingId)}/applications`,
        { send },
      ),
    ),
    projectApplication,
  );
  return rows.filter((a) => a.jobPostingId === postingId);
}

export async function decideApplication(
  session: Session,
  api: string,
  applicationId: string,
  decision: "accept" | "reject",
  send?: Send,
) {
  const res = await apiRequest(
    session,
    api,
    "PATCH",
    `/api/jobs/applications/${segment(applicationId)}/${decision}`,
    { send },
  );
  requireOk(res);
}

export async function offers(
  session: Session,
  api: string,
  box: "received" | "sent",
  send?: Send,
) {
  const path =
    box === "received" ? "/api/jobs/offers/received" : "/api/jobs/offers";
  return listOf(
    await json(await apiRequest(session, api, "GET", path, { send })),
    projectOffer,
  );
}

export async function decideOffer(
  session: Session,
  api: string,
  offerId: string,
  decision: "accepted" | "declined",
  send?: Send,
) {
  return projectOffer(
    await json(
      await apiRequest(
        session,
        api,
        "PATCH",
        `/api/jobs/offers/${segment(offerId)}/status`,
        {
          body: { status: decision },
          send,
        },
      ),
    ),
  );
}

export async function withdrawOffer(
  session: Session,
  api: string,
  offerId: string,
  send?: Send,
) {
  const res = await apiRequest(
    session,
    api,
    "DELETE",
    `/api/jobs/offers/${segment(offerId)}`,
    { send },
  );
  if (res.status === 404) return;
  requireOk(res);
}

export async function myProjects(
  session: Session,
  api: string,
  profileId: string,
  send?: Send,
) {
  return listOf(
    await json(await apiRequest(session, api, "GET", "/api/jobs", { send })),
    (row) => projectSummary(row, profileId),
  );
}

export async function advanceProject(
  session: Session,
  api: string,
  jobId: string,
  status: ProjectStatus,
  profileId: string,
  send?: Send,
) {
  return projectSummary(
    await json(
      await apiRequest(
        session,
        api,
        "PATCH",
        `/api/jobs/${segment(jobId)}/status`,
        { body: { status }, send },
      ),
    ),
    profileId,
  );
}
export async function voteJob(
  session: Session,
  api: string,
  postingId: string,
  direction: "up" | "down",
  send?: Send,
) {
  const path = `/api/jobpostings/${segment(postingId)}/${direction === "up" ? "upvote" : "downvote"}`;
  return projectJobPosting(
    await json(await apiRequest(session, api, "PATCH", path, { send })),
  );
}

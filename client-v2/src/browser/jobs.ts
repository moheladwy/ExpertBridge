import { entityId } from "../contracts/entity";
import {
  applyBody,
  jobBody,
  jobEdit,
  listOf,
  offerBody,
  projectApplication,
  projectJobPosting,
  projectJobsPage,
  projectOffer,
  projectSummary,
  validateApply,
  validateJob,
  validateOffer,
  type ApplyForm,
  type JobForm,
  type OfferForm,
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

/**
 * Sends only the fields that differ from `initial` (the loaded job); returns null and
 * sends nothing when the owner changed nothing.
 */
export async function editJob(
  session: Session,
  api: string,
  postingId: string,
  initial: JobForm,
  form: JobForm,
  send?: Send,
) {
  if (Object.keys(validateJob(form)).length) throw new ApiFailure("invalid");
  const body = jobEdit(initial, form);
  if (!Object.keys(body).length) return null;
  return projectJobPosting(
    await json(
      await apiRequest(
        session,
        api,
        "PATCH",
        `/api/jobpostings/${segment(postingId)}`,
        { body, send },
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
  if (Object.keys(validateApply(form)).length) throw new ApiFailure("invalid");
  const body = applyBody(postingId, form);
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

/** The project a hire or offer acceptance created, read from its JobResponse. */
async function createdProject(res: Response) {
  const job: unknown = await json(res);
  const projectId =
    job && typeof job === "object" && "id" in job ? job.id : undefined;
  return entityId(projectId) ? projectId : null;
}

/** Accepting returns the created project's ID (JobResponse); rejecting returns null. */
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
  if (decision === "reject") {
    requireOk(res);
    return { projectId: null };
  }
  return { projectId: await createdProject(res) };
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

/** PATCH /jobs/offers/{id}/accept (JobOffersController) returns the created project. */
export async function acceptOffer(
  session: Session,
  api: string,
  offerId: string,
  send?: Send,
) {
  const res = await apiRequest(
    session,
    api,
    "PATCH",
    `/api/jobs/offers/${segment(offerId)}/accept`,
    { send },
  );
  return { projectId: await createdProject(res) };
}

export async function declineOffer(
  session: Session,
  api: string,
  offerId: string,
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
          body: { status: "declined" },
          send,
        },
      ),
    ),
  );
}

/** Direct offer from a profile; validated with the API's limits before anything is sent. */
export async function sendOffer(
  session: Session,
  api: string,
  workerId: string,
  form: OfferForm,
  send?: Send,
) {
  if (!entityId(workerId) || Object.keys(validateOffer(form)).length)
    throw new ApiFailure("invalid");
  return projectOffer(
    await json(
      await apiRequest(session, api, "POST", "/api/jobs/offers", {
        body: offerBody(workerId, form),
        send,
      }),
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

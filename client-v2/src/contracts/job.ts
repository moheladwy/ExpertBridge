import {
  editedAfter,
  projectMedia,
  projectTags,
  publicHandle,
  type Media,
} from "./post";
import { entityId } from "./entity";
import { formatAmount, moneyBounds, readMoney } from "./money";

/** Browser-safe projections of job postings, applications, offers and projects. */
type Person = {
  name: string;
  initials: string;
  profileId: string | null;
  handle: string | null;
  jobTitle: string;
};
export type JobPosting = {
  id: string;
  title: string;
  content: string;
  author: Person;
  createdAt: string | null;
  editedAt: string | null;
  budget: number;
  /** Display summary: "Remote" when unset, shortened with an ellipsis past 120 characters. */
  area: string;
  /** The exact stored location ("" when unset); the only value an editor may start from. */
  areaValue: string;
  applied: boolean;
  vote: "up" | "down" | null;
  media: Media[];
  upvotes: number;
  downvotes: number;
  comments: number;
  tags: string[];
};
export type JobsPage = {
  jobs: JobPosting[];
  next: {
    after: number | null;
    lastIdCursor: string | null;
    embedding: string | null;
  } | null;
};
/** "Unknown" fails closed: no decision is offered for a status this client cannot read. */
export type ApplicationStatus = "Pending" | "Rejected" | "Hired" | "Unknown";
export type Application = {
  id: string;
  jobPostingId: string;
  /** Reputation is the API's comment score; null when absent. Ratings are never synthesized. */
  applicant: Person & { reputation: number | null };
  coverLetter: string;
  offeredCost: number;
  status: ApplicationStatus;
  appliedAt: string | null;
  jobId: string | null;
  /** The API confirmed the hirer can open the linked project. */
  jobAvailable: boolean;
};
export type Offer = {
  id: string;
  title: string;
  description: string;
  budget: number;
  area: string;
  state: "pending" | "accepted" | "declined";
  /** The project an accepted offer created (#479); null otherwise or when the API omits it. */
  jobId: string | null;
  createdAt: string | null;
  author: Person;
  worker: Person;
};
export const projectStatuses = [
  "Offered",
  "Accepted",
  "InProgress",
  "Completed",
  "PendingClientApproval",
  "Declined",
  "Cancelled",
] as const;
export type ProjectStatus = (typeof projectStatuses)[number];
export type ProjectSummary = {
  id: string;
  title: string;
  description: string;
  status: ProjectStatus;
  area: string;
  actualCost: number;
  /** JobResponse.isPaid; null when the API did not state it, so nothing is claimed. */
  paid: boolean | null;
  startedAt: string | null;
  endedAt: string | null;
  role: "Hirer" | "Worker";
  other: Person;
  updatedAt: string | null;
};

function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw Error("Invalid item");
  return v as Record<string, unknown>;
}
function text(v: unknown, max = 5000) {
  if (typeof v !== "string") throw Error("Invalid text");
  return v.trim().slice(0, max);
}
function optional(v: unknown, max = 200) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}
function count(v: unknown) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0)
    throw Error("Invalid count");
  return v;
}
function money(v: unknown) {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1_000_000)
    throw Error("Invalid amount");
  return v;
}
function date(v: unknown) {
  return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null;
}
function id(v: unknown) {
  const s = String(v ?? "");
  if (!entityId(s)) throw Error("Invalid id");
  return s;
}
export function person(v: unknown): Person {
  const a = v == null ? null : record(v);
  const name =
    [a?.firstName, a?.lastName]
      .map((n) => optional(n, 80))
      .filter(Boolean)
      .join(" ") || "Community member";
  return {
    name,
    initials: name
      .split(/\s+/)
      .map((w) => Array.from(w)[0] ?? "")
      .join("")
      .slice(0, 2)
      .toUpperCase(),
    profileId: a && entityId(String(a.id ?? "")) ? String(a.id) : null,
    handle: publicHandle(a?.username),
    jobTitle: optional(a?.jobTitle, 80),
  };
}
const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 2,
});
export const formatMoney = (n: number) => usd.format(n);

/** Location display: never silently cut; a shortened summary is marked with an ellipsis. */
function areaSummary(exact: string) {
  if (!exact) return "Remote";
  const chars = Array.from(exact);
  return chars.length > 120 ? chars.slice(0, 119).join("") + "…" : exact;
}
/** Exact stored location up to the API's 450-character limit; longer rows are invalid. */
function areaExact(v: unknown) {
  if (v == null) return "";
  if (typeof v !== "string" || v.length > AREA_MAX) throw Error("Invalid area");
  return v;
}

export function projectJobPosting(v: unknown): JobPosting {
  const j = record(v);
  return {
    id: id(j.id),
    title: text(j.title, 256),
    content: text(j.content),
    author: person(j.author),
    createdAt: date(j.createdAt),
    budget: money(j.budget),
    area: areaSummary(areaExact(j.area).trim()),
    areaValue: areaExact(j.area),
    applied: j.isAppliedFor === true,
    vote: j.isUpvoted === true ? "up" : j.isDownvoted === true ? "down" : null,
    media: projectMedia(j.medias),
    upvotes: count(j.upvotes ?? 0),
    downvotes: count(j.downvotes ?? 0),
    comments: count(j.comments ?? 0),
    tags: projectTags(j.tags, optional(j.language, 20)),
    editedAt: editedAfter(date(j.createdAt), j.lastModified),
  };
}

export function projectJobsPage(v: unknown): JobsPage {
  const r = record(v);
  if (!Array.isArray(r.jobPostings)) throw Error("Invalid jobs");
  const jobs = r.jobPostings.flatMap((row) => {
    try {
      return [projectJobPosting(row)];
    } catch {
      return [];
    }
  });
  const info = r.pageInfo == null ? null : record(r.pageInfo);
  return {
    jobs,
    next:
      info?.hasNextPage === true
        ? {
            after:
              typeof info.endCursor === "number" &&
              Number.isFinite(info.endCursor)
                ? info.endCursor
                : null,
            lastIdCursor:
              typeof info.nextIdCursor === "string" ? info.nextIdCursor : null,
            embedding:
              typeof info.embedding === "string" ? info.embedding : null,
          }
        : null,
  };
}

export function projectApplication(v: unknown): Application {
  const a = record(v);
  const p = a.applicant == null ? null : record(a.applicant);
  const jobId = entityId(a.jobId) ? a.jobId : null;
  // Hired exactly when a project is linked (JobApplicationQueries); anything else is unreadable.
  const status: ApplicationStatus =
    a.status === "Hired" && jobId
      ? "Hired"
      : (a.status === "Pending" || a.status === "Rejected") && !jobId
        ? a.status
        : "Unknown";
  return {
    id: id(a.id),
    jobPostingId: id(a.jobPostingId),
    applicant: {
      ...person(p),
      reputation:
        typeof p?.reputation === "number" && Number.isSafeInteger(p.reputation)
          ? p.reputation
          : null,
    },
    coverLetter: optional(a.coverLetter, 1000),
    offeredCost: money(a.offeredCost),
    status,
    appliedAt: date(a.appliedAt),
    jobId,
    jobAvailable: status === "Hired" && a.jobAvailable === true,
  };
}

export type ApplicationOrder =
  "Lowest bid" | "Highest bid" | "Newest" | "Oldest";
export const applicationOrders: ApplicationOrder[] = [
  "Lowest bid",
  "Highest bid",
  "Newest",
  "Oldest",
];
/** Stable comparison order; equal bids show the newest first, as the legacy list did. */
export function orderApplications(
  rows: Application[],
  order: ApplicationOrder,
) {
  const time = (a: Application) => (a.appliedAt ? Date.parse(a.appliedAt) : 0);
  const compare = (a: Application, b: Application) => {
    switch (order) {
      case "Lowest bid":
        return a.offeredCost - b.offeredCost || time(b) - time(a);
      case "Highest bid":
        return b.offeredCost - a.offeredCost || time(b) - time(a);
      case "Newest":
        return time(b) - time(a);
      case "Oldest":
        return time(a) - time(b);
    }
  };
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => compare(a.row, b.row) || a.index - b.index)
    .map(({ row }) => row);
}
/** A bid compared with the posted budget, computed in whole cents. */
export function budgetDelta(bid: number, budget: number) {
  const cents = Math.round(bid * 100) - Math.round(budget * 100);
  if (cents === 0) return "Matches the budget";
  const amount = formatAmount(Math.abs(cents) / 100);
  const percent =
    budget > 0 ? ` (${Math.round(Math.abs(cents) / budget)}%)` : "";
  return `${amount}${percent} ${cents < 0 ? "under" : "over"} budget`;
}

export function projectOffer(v: unknown): Offer {
  const o = record(v);
  return {
    id: id(o.id),
    title: text(o.title, OFFER_TITLE_MAX),
    description: text(o.description),
    budget: money(o.budget),
    area: areaSummary(areaExact(o.area).trim()),
    state:
      o.isAccepted === true
        ? "accepted"
        : o.isDeclined === true
          ? "declined"
          : "pending",
    jobId: entityId(o.jobId) ? o.jobId : null,
    createdAt: date(o.createdAt),
    author: person(o.author),
    worker: person(o.worker),
  };
}

export type OfferFolder = "sent" | "received";
/**
 * Bare /offers opens Sent: the hirer's notices link there (NotificationFacade), while
 * the worker's notices name ?tab=received explicitly.
 */
export function offerFolder(tab: string | null): OfferFolder {
  return tab === "received" ? "received" : "sent";
}

export function projectSummary(v: unknown, profileId: string): ProjectSummary {
  const j = record(v);
  const role =
    j.authorId === profileId
      ? "Hirer"
      : j.workerId === profileId
        ? "Worker"
        : null;
  if (!role) throw Error("Not a participant");
  const status = projectStatuses.find((s) => s === j.status);
  if (!status) throw Error("Invalid status");
  return {
    id: id(j.id),
    title: text(j.title, 256),
    description: optional(j.description, 5000),
    status,
    area: areaSummary(areaExact(j.area).trim()),
    actualCost: money(j.actualCost),
    paid: typeof j.isPaid === "boolean" ? j.isPaid : null,
    startedAt: date(j.startedAt),
    endedAt: date(j.endedAt),
    role,
    other: person(role === "Hirer" ? j.worker : j.author),
    updatedAt: date(j.updatedAt),
  };
}
export function listOf<T>(v: unknown, project: (row: unknown) => T): T[] {
  if (!Array.isArray(v)) throw Error("Invalid list");
  return v.flatMap((row) => {
    try {
      return [project(row)];
    } catch {
      return [];
    }
  });
}
export type ProjectFolder = "active" | "completed" | "closed";
export const projectFolders: ProjectFolder[] = [
  "active",
  "completed",
  "closed",
];
/** Completed means finished work only; declined and cancelled records are closed, not completed. */
export function projectFolder(s: ProjectStatus): ProjectFolder {
  if (s === "Completed") return "completed";
  if (s === "Declined" || s === "Cancelled") return "closed";
  return "active";
}
/** Calendar day for project dates, in UTC so every viewer reads the same day. */
export function formatDay(iso: string) {
  return new Date(iso).toLocaleDateString("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
/** JobResponse.isPaid, stated as-is; a missing flag is reported as unknown. */
export function paymentLabel(paid: boolean | null) {
  return paid === true
    ? "Paid"
    : paid === false
      ? "Not paid"
      : "Payment status unavailable";
}

/** The single next lifecycle step each role may take; mirrors JobService transitions. */
export function nextStep(status: ProjectStatus, role: "Hirer" | "Worker") {
  if (role === "Worker" && status === "Accepted")
    return { status: "InProgress", label: "Start job" } as const;
  if (role === "Worker" && status === "InProgress")
    return {
      status: "PendingClientApproval",
      label: "Submit for approval",
    } as const;
  if (role === "Hirer" && status === "PendingClientApproval")
    return { status: "Completed", label: "Approve completed work" } as const;
  return null;
}
const statusLabels = new Map<string, string>(
  Object.entries({
    Offered: "Offered",
    Accepted: "Accepted",
    InProgress: "In progress",
    Completed: "Completed",
    PendingClientApproval: "Awaiting approval",
    Declined: "Declined",
    Cancelled: "Cancelled",
  } satisfies Record<ProjectStatus, string>),
);
export const statusLabel = (status: string) =>
  statusLabels.get(status) ?? status;

export type JobOrder =
  "Recommended" | "Recent" | "Highest budget" | "Most engaged";
export const jobOrders: JobOrder[] = [
  "Recommended",
  "Recent",
  "Highest budget",
  "Most engaged",
];
export function orderJobs(jobs: JobPosting[], order: JobOrder) {
  if (order === "Recommended") return jobs;
  const score = (job: JobPosting) => {
    switch (order) {
      case "Recent":
        return job.createdAt ? Date.parse(job.createdAt) : 0;
      case "Highest budget":
        return job.budget;
      case "Most engaged":
        return job.upvotes + job.downvotes + job.comments;
    }
  };
  return jobs
    .map((job, index) => ({ job, index }))
    .sort((a, b) => score(b.job) - score(a.job) || a.index - b.index)
    .map(({ job }) => job);
}
export function mergeJobs(existing: JobPosting[], incoming: JobPosting[]) {
  const byId = new Map(existing.map((j) => [j.id, j]));
  const order = existing.map((j) => j.id);
  for (const j of incoming) {
    if (!byId.has(j.id)) order.push(j.id);
    byId.set(j.id, j);
  }
  return order.map((id) => {
    const job = byId.get(id);
    if (!job) throw Error("Missing merged job");
    return job;
  });
}

// Any script tag opening or closing (stricter than the API, which only rejects complete pairs).
const scriptTag = /<\/?\s*script\b/i;
const htmlTag = /<[^>]+>/;
const dangerous = /(javascript:|data:text\/html|on\w+\s*=)/i;
const words = (s: string) => s.trim().split(/\s+/u).filter(Boolean).length;
export type JobForm = {
  title: string;
  budget: string;
  area: string;
  content: string;
};
export type JobErrors = Partial<Record<keyof JobForm, string>>;
/** Job posting and offer area limit (GlobalEntitiesConstraints.MaxIdLength). */
export const AREA_MAX = 450;
/** CreateJobOffer limits (GlobalEntitiesConstraints.MaxTitleLength / MaxDescriptionLength). */
export const OFFER_TITLE_MAX = 500;
export const OFFER_DESCRIPTION_MAX = 1000;
export function validateJob(f: JobForm): JobErrors {
  const e: JobErrors = {};
  const t = f.title.trim();
  if (words(t) < 3) e.title = "Use at least 3 words.";
  else if (t.length > 256) e.title = "Use 256 characters or fewer.";
  else if (htmlTag.test(t)) e.title = "Remove HTML tags from the title.";
  const b = readMoney(f.budget, moneyBounds.budget);
  if (!b.ok) e.budget = b.error;
  if (f.area.trim().length > AREA_MAX)
    e.area = `Use ${AREA_MAX} characters or fewer.`;
  const c = f.content.trim();
  if (words(c) < 10) e.content = "Use at least 10 words.";
  else if (c.length > 5000) e.content = "Use 5,000 characters or fewer.";
  else if (scriptTag.test(c) || dangerous.test(c))
    e.content = "Remove script or link code from the description.";
  return e;
}
/** The serialized amount is the same strictly read value the form displayed. */
function strictAmount(input: string, bounds: { min: number; max: number }) {
  const r = readMoney(input, bounds);
  if (!r.ok) throw Error(r.error);
  return r.value;
}
export function jobBody(f: JobForm) {
  return {
    title: f.title.trim(),
    content: f.content.trim(),
    budget: strictAmount(f.budget, moneyBounds.budget),
    area: f.area.trim() || "Remote",
  };
}
/**
 * PATCH only what the owner changed: EditJobPostingRequest treats omitted fields as
 * unchanged, so an unrelated edit can never rewrite the stored location, title or budget.
 */
export function jobEdit(initial: JobForm, f: JobForm) {
  const next = jobBody(f);
  const body: Partial<typeof next> = {};
  if (f.title.trim() !== initial.title.trim()) body.title = next.title;
  if (f.content.trim() !== initial.content.trim()) body.content = next.content;
  const before = readMoney(initial.budget, { min: 0, max: Infinity });
  if (!before.ok || before.value !== next.budget) body.budget = next.budget;
  if (f.area.trim() !== initial.area.trim()) body.area = next.area;
  return body;
}
export type ApplyForm = { offeredCost: string; coverLetter: string };
export function validateApply(f: ApplyForm) {
  const e: Partial<Record<keyof ApplyForm, string>> = {};
  const cost = readMoney(f.offeredCost, moneyBounds.bid);
  if (!cost.ok) e.offeredCost = cost.error;
  if (f.coverLetter.trim().length > 1000)
    e.coverLetter = "Use 1,000 characters or fewer.";
  else if (scriptTag.test(f.coverLetter) || dangerous.test(f.coverLetter))
    e.coverLetter = "Remove script or link code from your message.";
  return e;
}
export function applyBody(postingId: string, f: ApplyForm) {
  return {
    jobPostingId: postingId,
    offeredCost: strictAmount(f.offeredCost, moneyBounds.bid),
    ...(f.coverLetter.trim() ? { coverLetter: f.coverLetter.trim() } : {}),
  };
}

export type OfferForm = {
  title: string;
  description: string;
  area: string;
  budget: string;
};
export type OfferErrors = Partial<Record<keyof OfferForm, string>>;
/** CreateJobOfferRequestValidator rules, checked before anything is sent. */
export function validateOffer(f: OfferForm): OfferErrors {
  const e: OfferErrors = {};
  const t = f.title.trim();
  if (!t) e.title = "Enter a title.";
  else if (t.length > OFFER_TITLE_MAX)
    e.title = `Use ${OFFER_TITLE_MAX} characters or fewer.`;
  else if (htmlTag.test(t)) e.title = "Remove HTML tags from the title.";
  const d = f.description.trim();
  if (!d) e.description = "Describe the work.";
  else if (d.length > OFFER_DESCRIPTION_MAX)
    e.description = "Use 1,000 characters or fewer.";
  else if (scriptTag.test(d) || dangerous.test(d))
    e.description = "Remove script or link code from the description.";
  const a = f.area.trim();
  if (!a) e.area = "Enter a location.";
  else if (a.length > AREA_MAX) e.area = `Use ${AREA_MAX} characters or fewer.`;
  const b = readMoney(f.budget, moneyBounds.offer);
  if (!b.ok) e.budget = b.error;
  return e;
}
/** The area is sent as typed; no location ID is ever invented for it (#467). */
export function offerBody(workerId: string, f: OfferForm) {
  return {
    title: f.title.trim(),
    description: f.description.trim(),
    area: f.area.trim(),
    budget: strictAmount(f.budget, moneyBounds.offer),
    workerId,
  };
}

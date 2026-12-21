import {
  editedAfter,
  projectMedia,
  projectTags,
  publicHandle,
  type Media,
} from "./post";
import { entityId } from "./entity";
import { isAsciiDecimal } from "./decimal";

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
  area: string;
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
export type Application = {
  id: string;
  jobPostingId: string;
  applicant: Person & { reputation: number; jobsDone: number };
  coverLetter: string;
  offeredCost: number;
  status: "Pending" | "Rejected" | "Hired";
  appliedAt: string | null;
  jobId: string | null;
};
export type Offer = {
  id: string;
  title: string;
  description: string;
  budget: number;
  area: string;
  state: "pending" | "accepted" | "declined";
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
  status: ProjectStatus;
  area: string;
  actualCost: number;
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

export function projectJobPosting(v: unknown): JobPosting {
  const j = record(v);
  return {
    id: id(j.id),
    title: text(j.title, 256),
    content: text(j.content),
    author: person(j.author),
    createdAt: date(j.createdAt),
    budget: money(j.budget),
    area: optional(j.area, 120) || "Remote",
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
  const status =
    a.status === "Rejected" || a.status === "Hired" ? a.status : "Pending";
  return {
    id: id(a.id),
    jobPostingId: id(a.jobPostingId),
    applicant: {
      ...person(p),
      reputation:
        typeof p?.reputation === "number" && Number.isFinite(p.reputation)
          ? p.reputation
          : 0,
      jobsDone:
        typeof p?.jobsDone === "number" && Number.isSafeInteger(p.jobsDone)
          ? p.jobsDone
          : 0,
    },
    coverLetter: optional(a.coverLetter, 1000),
    offeredCost: money(a.offeredCost),
    status,
    appliedAt: date(a.appliedAt),
    jobId: entityId(String(a.jobId ?? "")) ? String(a.jobId) : null,
  };
}

export function projectOffer(v: unknown): Offer {
  const o = record(v);
  return {
    id: id(o.id),
    title: text(o.title, 256),
    description: text(o.description),
    budget: money(o.budget),
    area: optional(o.area, 120) || "Remote",
    state:
      o.isAccepted === true
        ? "accepted"
        : o.isDeclined === true
          ? "declined"
          : "pending",
    createdAt: date(o.createdAt),
    author: person(o.author),
    worker: person(o.worker),
  };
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
    status,
    area: optional(j.area, 120) || "Remote",
    actualCost: money(j.actualCost),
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
export const isActive = (s: ProjectStatus) =>
  s === "Accepted" ||
  s === "InProgress" ||
  s === "PendingClientApproval" ||
  s === "Offered";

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
export function parseMoney(v: string) {
  const s = v.trim().replace(/[$,\s]/g, "");
  if (!isAsciiDecimal(s)) return null;
  return Number(s);
}
export function validateJob(f: JobForm): JobErrors {
  const e: JobErrors = {};
  const t = f.title.trim();
  if (words(t) < 3) e.title = "Use at least 3 words.";
  else if (t.length > 256) e.title = "Use 256 characters or fewer.";
  else if (htmlTag.test(t)) e.title = "Remove HTML tags from the title.";
  const b = parseMoney(f.budget);
  if (b === null || b < 1 || b > 1_000_000)
    e.budget = "Enter a budget from $1 to $1,000,000.";
  if (f.area.trim().length > 120) e.area = "Use 120 characters or fewer.";
  const c = f.content.trim();
  if (words(c) < 10) e.content = "Use at least 10 words.";
  else if (c.length > 5000) e.content = "Use 5,000 characters or fewer.";
  else if (scriptTag.test(c) || dangerous.test(c))
    e.content = "Remove script or link code from the description.";
  return e;
}
export function jobBody(f: JobForm) {
  return {
    title: f.title.trim(),
    content: f.content.trim(),
    budget: parseMoney(f.budget),
    area: f.area.trim() || "Remote",
  };
}
export type ApplyForm = { offeredCost: string; coverLetter: string };
export function validateApply(f: ApplyForm) {
  const e: Partial<Record<keyof ApplyForm, string>> = {};
  const cost = parseMoney(f.offeredCost);
  if (cost === null || cost > 1_000_000)
    e.offeredCost = "Enter your price from $0 to $1,000,000.";
  if (f.coverLetter.trim().length > 1000)
    e.coverLetter = "Use 1,000 characters or fewer.";
  else if (scriptTag.test(f.coverLetter) || dangerous.test(f.coverLetter))
    e.coverLetter = "Remove script or link code from your message.";
  return e;
}

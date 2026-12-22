import { entityId } from "../contracts/entity";
import { projectComments } from "../contracts/discussion";
import { retryAfter } from "../contracts/public-status";
import { apiRequest, failure, type Send } from "./api";

/**
 * Affirmative public visibility for posts and jobs (#413 K5, J31, L1, L2).
 *
 * The API's job detail, feed, search and discovery reads are broader than public visibility: they
 * return postings that are hidden or whose author is banned or deleted. Its comment reads apply
 * that visibility (PublicPosts / PublicJobPostings), so an anonymous comment read is the proof the
 * server render also requires, validated the same way (every row and nested reply must belong to
 * the item). A card, panel row or restored detail document is shown only after a proof that
 * started at or after the surface's mark: the mount for a restored document or a warm list, the
 * request start for a search or panel result. A cached row from an earlier visit or an earlier
 * result attempt is never proof.
 *
 * Proofs cost one API read each, against the anonymous per-client budget, so they go through one
 * queue: at most four run at once, the lowest priority number first (the rows on screen before
 * the lookahead, main lists before side panels), a surface that unmounts or starts a new attempt
 * cancels what only it still needed, and a throttled or unavailable answer pauses the queue for
 * the server's Retry-After before anything else is sent.
 */
export type Visible = "post" | "job";
export type Verdict = "visible" | "missing" | "denied" | "unknown";

type Proof = { verdict: Verdict; since: number };

/** An opaque surface attempt that asked for proofs (see releaseProofs). */
export type ProofOwner = object;

type Job = {
  key: string;
  kind: Visible;
  id: string;
  api: string;
  send?: Send;
  /** The mark when the proof was requested; its answer counts for surfaces marked up to here. */
  since: number;
  priority: number;
  order: number;
  /** Surfaces still waiting for it; a job with none left is cancelled. */
  owners: Set<ProofOwner>;
  /** Requested without an owner: never cancelled. */
  pinned: boolean;
  state: "queued" | "running";
  controller: AbortController;
  promise: Promise<Verdict | null>;
  settle: (verdict: Verdict | null) => void;
};

let clock = 0;
let version = 0;
let order = 0;
const proofs = new Map<string, Proof>();
const flights = new Map<string, Job>();
const listeners = new Set<() => void>();
const queued: Job[] = [];
const owned = new Map<ProofOwner, Set<Job>>();
let running = 0;
// Bumped by resetVisibility so answers of an abandoned queue are ignored.
let generation = 0;
let pausedUntil = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
// The checks share the API's per-client budget with the page's own reads.
const parallel = 4;
/** The API's own rate-limit answer is Retry-After: 60 (RateLimiting.cs); used when unreadable. */
const throttledWait = 60_000;
/** An unreachable check (offline, or a refusal the browser cannot read) backs off briefly. */
const unreachableWait = 5_000;
const unavailableWait = 5_000;

const keyOf = (kind: Visible, id: string) => kind + ":" + id;
function emit() {
  version++;
  for (const listener of listeners) listener();
}

/** A monotonic mark. A surface counts only proofs that started at or after its mark. */
export function visibilityMark() {
  return ++clock;
}
export function subscribeVisibility(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function visibilityVersion() {
  return version;
}
/** When the queue may send again after a throttled or unavailable answer (epoch ms), else 0. */
export function proofPause() {
  return pausedUntil > Date.now() ? pausedUntil : 0;
}

/** The verdict a surface with this mark may use, "pending" while a usable check runs, or null. */
export function proofOf(
  kind: Visible,
  id: string,
  since: number,
): Verdict | "pending" | null {
  const key = keyOf(kind, id);
  const flight = flights.get(key);
  const proof = proofs.get(key);
  // A newer check in flight supersedes an older answer (for example a retry after "unknown").
  if (flight && flight.since >= since && (!proof || flight.since > proof.since))
    return "pending";
  if (proof && proof.since >= since) return proof.verdict;
  return null;
}

/** The last settled answer usable at this mark, ignoring a newer check still in flight. */
export function settledProof(kind: Visible, id: string, since: number) {
  const proof = proofs.get(keyOf(kind, id));
  return proof && proof.since >= since ? proof.verdict : null;
}

function record(kind: Visible, id: string, proof: Proof) {
  const key = keyOf(kind, id);
  const now = proofs.get(key);
  if (now && now.since > proof.since) return;
  proofs.set(key, proof);
}

/**
 * A definitive answer this viewer observed elsewhere, for example its thread read of the item
 * returning 403 or 404 (#413 L2). It is newer than every proof started before it, so every
 * surface (document body and title, cards, panels) withholds the item until a later check proves
 * it public again.
 */
export function observeVerdict(
  kind: Visible,
  id: string,
  verdict: "missing" | "denied",
) {
  record(kind, id, { verdict, since: visibilityMark() });
  emit();
}

function verdictOf(status: number): Verdict {
  const kind = failure(status);
  if (kind === "missing") return "missing";
  // The proof is anonymous, so 401 and 403 both mean "not public".
  if (kind === "denied" || kind === "reauth") return "denied";
  return "unknown";
}

/** Milliseconds to wait from a Retry-After value (delay-seconds or an HTTP date), or null. */
export function retryDelay(value: string | null, now = Date.now()) {
  const after = retryAfter(value, now);
  if (after === null) return null;
  if (/^\d+$/.test(after)) return Number(after) * 1000;
  return Math.max(0, Date.parse(after) - now);
}

type Answer = { verdict: Verdict; wait?: number };

/**
 * The anonymous visibility read, validated like the server render's (U/job, U/discussion): only
 * a thread whose every row and reply names this item is an affirmative answer.
 */
async function probe(
  kind: Visible,
  id: string,
  api: string,
  send?: Send,
  signal?: AbortSignal,
): Promise<Answer> {
  if (!entityId(id)) return { verdict: "missing" };
  const path =
    kind === "post"
      ? `/api/posts/${id}/comments`
      : `/api/jobPostings/${id}/comments`;
  let res: Response;
  try {
    res = await apiRequest(null, api, "GET", path, { send, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { verdict: "unknown", wait: unreachableWait };
  }
  if (!res.ok) {
    const verdict = verdictOf(res.status);
    if (res.status === 429)
      return {
        verdict,
        wait: retryDelay(res.headers.get("retry-after")) ?? throttledWait,
      };
    if (res.status === 503)
      return {
        verdict,
        wait: retryDelay(res.headers.get("retry-after")) ?? unavailableWait,
      };
    return { verdict };
  }
  try {
    projectComments(
      id,
      await res.json(),
      kind === "post" ? "postId" : "jobPostingId",
    );
    return { verdict: "visible" };
  } catch (error) {
    if (signal?.aborted) throw error;
    // Unreadable, malformed or naming another item: the server answers 502 for the same body.
    return { verdict: "unknown" };
  }
}

/** One anonymous visibility read, outside the queue (tests and diagnostics). */
export async function readVisibility(
  kind: Visible,
  id: string,
  api: string,
  send?: Send,
): Promise<Verdict> {
  return (await probe(kind, id, api, send)).verdict;
}

function pause(wait: number) {
  const until = Date.now() + wait;
  if (until <= pausedUntil) return;
  pausedUntil = until;
  emit();
}

function forget(job: Job) {
  for (const owner of job.owners) owned.get(owner)?.delete(job);
  job.owners.clear();
  if (flights.get(job.key) === job) flights.delete(job.key);
}

function start(job: Job) {
  job.state = "running";
  running++;
  const current = generation;
  probe(job.kind, job.id, job.api, job.send, job.controller.signal).then(
    ({ verdict, wait }) => {
      if (current !== generation) {
        job.settle(null);
        return;
      }
      running--;
      if (wait) pause(wait);
      record(job.kind, job.id, { verdict, since: job.since });
      forget(job);
      job.settle(verdict);
      emit();
      pump();
    },
    () => {
      // Cancelled: nobody needed the answer any more.
      if (current !== generation) {
        job.settle(null);
        return;
      }
      running--;
      forget(job);
      job.settle(null);
      pump();
    },
  );
}

function pump() {
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  const wait = pausedUntil - Date.now();
  if (wait > 0) {
    // Also wakes the surfaces that show the wait when it ends.
    timer = setTimeout(pump, wait);
    return;
  }
  if (pausedUntil) {
    pausedUntil = 0;
    emit();
  }
  while (running < parallel && queued.length) {
    const [first] = queued;
    let next = 0;
    let best = first;
    for (const [i, job] of queued.entries()) {
      if (
        job.priority < best.priority ||
        (job.priority === best.priority && job.order < best.order)
      ) {
        next = i;
        best = job;
      }
    }
    queued.splice(next, 1);
    start(best);
  }
}

function adopt(job: Job, owner: ProofOwner | undefined, priority: number) {
  if (!owner) job.pinned = true;
  else {
    job.owners.add(owner);
    let jobs = owned.get(owner);
    if (!jobs) owned.set(owner, (jobs = new Set()));
    jobs.add(job);
  }
  if (priority < job.priority) job.priority = priority;
}

/**
 * Prove one item for a surface with this mark. A check already requested at or after the mark
 * is joined (one read per item within an attempt); `fresh` always requests a new one (a retry).
 * Lower `priority` runs first. Resolves null if every surface that wanted it was released first.
 */
export function proveVisible(
  kind: Visible,
  id: string,
  api: string,
  {
    since,
    fresh = false,
    send,
    owner,
    priority = 0,
  }: {
    since: number;
    fresh?: boolean;
    send?: Send;
    owner?: ProofOwner;
    priority?: number;
  },
): Promise<Verdict | null> {
  const key = keyOf(kind, id);
  const flight = flights.get(key);
  if (flight && flight.since >= since && !fresh) {
    adopt(flight, owner, priority);
    return flight.promise;
  }
  const proof = proofs.get(key);
  if (proof && proof.since >= since && !fresh)
    return Promise.resolve(proof.verdict);
  let settle!: (verdict: Verdict | null) => void;
  const promise = new Promise<Verdict | null>((resolve) => (settle = resolve));
  const job: Job = {
    key,
    kind,
    id,
    api,
    send,
    since: visibilityMark(),
    priority,
    order: ++order,
    owners: new Set(),
    pinned: false,
    state: "queued",
    controller: new AbortController(),
    promise,
    settle,
  };
  adopt(job, owner, priority);
  flights.set(key, job);
  queued.push(job);
  emit();
  pump();
  return promise;
}

/**
 * A surface attempt ended (unmount, a new search, filter or retry). Checks only it still wanted
 * leave the queue, and one already sent is aborted; checks shared with another surface go on.
 */
export function releaseProofs(owner: ProofOwner) {
  const jobs = owned.get(owner);
  owned.delete(owner);
  if (!jobs) return;
  let changed = false;
  for (const job of jobs) {
    job.owners.delete(owner);
    if (job.owners.size || job.pinned) continue;
    changed = true;
    if (flights.get(job.key) === job) flights.delete(job.key);
    if (job.state === "queued") {
      queued.splice(queued.indexOf(job), 1);
      job.settle(null);
    } else job.controller.abort();
  }
  if (changed) emit();
}

/**
 * Posts only: the API's post feed, search, similar and suggested reads all apply public visibility
 * (PublicPosts), so a fresh list read that started at `since` proves its rows. Job lists are
 * broader than public visibility and are never vouched for.
 */
export function vouch(kind: "post", ids: readonly string[], since: number) {
  for (const id of ids) record(kind, id, { verdict: "visible", since });
  if (ids.length) emit();
}

const claimed = new Set<string>();
/**
 * Server-rendered documents and showcase rows carry a one-time proof token. The first mount of a
 * token is what the server just proved; any later mount of the same token is a restoration from
 * the router cache (Back, forward) or a remount, and must be proven again before it is shown.
 */
export function documentClaimed(token: string) {
  return claimed.has(token);
}
export function claimDocument(token: string) {
  claimed.add(token);
}

/**
 * True from a history traversal (Back, Forward, router.back) until the router's next history
 * write, which Next.js makes when it commits the restored page (HistoryUpdater's replaceState).
 * Everything mounted in between is a restoration from the router's caches, whatever its token:
 * Next.js may restore a payload this tab never committed (a cache entry written after the
 * visit, or a prefetch), whose token was never claimed. Uses the Navigation API (its `navigate`
 * event fires for traversals before `popstate`, and for every pushState and replaceState);
 * without it, token claims alone decide.
 */
let traversing = false;
let watched: EventTarget | null = null;
function onNavigate(event: Event) {
  traversing =
    (event as Event & { navigationType?: string }).navigationType ===
    "traverse";
}
export function historyTraversal() {
  if (typeof window === "undefined") return false;
  const nav = (window as unknown as { navigation?: EventTarget }).navigation;
  if (nav && watched !== nav) {
    watched?.removeEventListener("navigate", onNavigate);
    nav.addEventListener("navigate", onNavigate);
    watched = nav;
  }
  return traversing;
}
// Listen from the first evaluation in the browser, before any Back can happen.
historyTraversal();

/** Test isolation only. */
export function resetVisibility() {
  generation++;
  for (const job of queued) job.settle(null);
  for (const job of flights.values()) job.controller.abort();
  proofs.clear();
  flights.clear();
  claimed.clear();
  traversing = false;
  owned.clear();
  queued.length = 0;
  running = 0;
  pausedUntil = 0;
  if (timer !== undefined) clearTimeout(timer);
  timer = undefined;
  emit();
}

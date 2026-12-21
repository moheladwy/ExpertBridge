import { entityId } from "../contracts/entity";
import { apiRequest, failure, type Send } from "./api";

/**
 * Affirmative public visibility for posts and jobs (#413 K5, J31).
 *
 * The API's job detail, feed, search and discovery reads are broader than public visibility: they
 * return postings that are hidden or whose author is banned or deleted. Its comment reads apply
 * that visibility (PublicPosts / PublicJobPostings), so an anonymous comment read is the proof the
 * server render also requires. A card, panel row or restored detail document is shown only after
 * a proof that started after the surface mounted. A cached row from an earlier visit (the router
 * cache on Back, a warm feed) is never proof, so revocation takes effect on the next mount.
 */
export type Visible = "post" | "job";
export type Verdict = "visible" | "missing" | "denied" | "unknown";

type Proof = { verdict: Verdict; since: number };
type Flight = { since: number; promise: Promise<Verdict> };

let clock = 0;
let version = 0;
const proofs = new Map<string, Proof>();
const flights = new Map<string, Flight>();
const listeners = new Set<() => void>();
const queue: (() => void)[] = [];
let running = 0;
// The checks share the API's per-client budget with the page's own reads.
const parallel = 4;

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

function record(kind: Visible, id: string, proof: Proof) {
  const key = keyOf(kind, id);
  const now = proofs.get(key);
  if (now && now.since > proof.since) return;
  proofs.set(key, proof);
}

function verdictOf(status: number): Verdict {
  const kind = failure(status);
  if (kind === "missing") return "missing";
  // The proof is anonymous, so 401 and 403 both mean "not public".
  if (kind === "denied" || kind === "reauth") return "denied";
  return "unknown";
}

function slot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      task()
        .then(resolve, reject)
        .finally(() => {
          running--;
          queue.shift()?.();
        });
    };
    if (running < parallel) start();
    else queue.push(start);
  });
}

/** The anonymous visibility read: the same one the server render requires (U/visibility). */
export async function readVisibility(
  kind: Visible,
  id: string,
  api: string,
  send?: Send,
): Promise<Verdict> {
  if (!entityId(id)) return "missing";
  const path =
    kind === "post"
      ? `/api/posts/${id}/comments`
      : `/api/jobPostings/${id}/comments`;
  try {
    const res = await apiRequest(null, api, "GET", path, { send });
    if (!res.ok) return verdictOf(res.status);
    // Only a readable thread is an affirmative answer.
    return Array.isArray(await res.json()) ? "visible" : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Prove one item for a surface with this mark. A check already in flight that started after the
 * mark is joined; `fresh` always starts a new one (a retry).
 */
export function proveVisible(
  kind: Visible,
  id: string,
  api: string,
  {
    since,
    fresh = false,
    send,
  }: { since: number; fresh?: boolean; send?: Send },
): Promise<Verdict> {
  const key = keyOf(kind, id);
  const flight = flights.get(key);
  if (flight && flight.since >= since && !fresh) return flight.promise;
  const proof = proofs.get(key);
  if (proof && proof.since >= since && !fresh)
    return Promise.resolve(proof.verdict);
  const started = visibilityMark();
  const promise = slot(() => readVisibility(kind, id, api, send)).then(
    (verdict) => {
      record(kind, id, { verdict, since: started });
      if (flights.get(key)?.promise === promise) flights.delete(key);
      emit();
      return verdict;
    },
  );
  flights.set(key, { since: started, promise });
  emit();
  return promise;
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
 * Server-rendered detail documents carry a one-time proof token. The first mount of a token is
 * the document the server just proved; any later mount of the same token is a restoration from
 * the router cache (Back, forward) or a remount, and must be proven again before it is shown.
 */
export function documentClaimed(token: string) {
  return claimed.has(token);
}
export function claimDocument(token: string) {
  claimed.add(token);
}

/** Test isolation only. */
export function resetVisibility() {
  proofs.clear();
  flights.clear();
  claimed.clear();
  queue.length = 0;
  running = 0;
  emit();
}

import { searchable, searchQuery } from "../contracts/profile";

export type SearchKind = "p" | "u" | "jobs";
export type RecentSearch = { term: string; kind: SearchKind };
/** Storage the history lives in; `localStorage` in the page, a fake in tests. */
export type RecentStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const kinds: readonly SearchKind[] = ["p", "u", "jobs"];
export const recentLimit = 5;
/**
 * Versioned, per-owner key. Members are keyed by account UID and guests share one guest list,
 * so one person's searches never surface for another. The legacy shared `recentSearches`
 * key is never read.
 */
export function recentKey(owner: string) {
  return `eb.search.recent.v1:${owner}`;
}
/** The owner for the current access state, or null while identity is unknown. */
export function recentOwner(access: {
  kind: string;
  session?: { uid: string };
}) {
  if (access.kind === "ready" && access.session?.uid)
    return "member:" + access.session.uid;
  if (access.kind === "guest") return "guest";
  return null;
}
function valid(v: unknown): RecentSearch | null {
  if (!v || typeof v !== "object") return null;
  const { term, kind } = v as Record<string, unknown>;
  if (typeof term !== "string" || !kinds.includes(kind as SearchKind))
    return null;
  const q = searchQuery(term);
  return searchable(q) && q === term
    ? { term, kind: kind as SearchKind }
    : null;
}
export function readRecent(store: RecentStore | null, owner: string) {
  try {
    const raw: unknown = JSON.parse(store?.getItem(recentKey(owner)) ?? "[]");
    if (!Array.isArray(raw)) return [];
    const out: RecentSearch[] = [];
    for (const item of raw) {
      const r = valid(item);
      if (r && !out.some((x) => x.term === r.term && x.kind === r.kind))
        out.push(r);
      if (out.length === recentLimit) break;
    }
    return out;
  } catch {
    return [];
  }
}
/** Record a typed search first, without duplicates, keeping the five most recent. */
export function saveRecent(
  store: RecentStore | null,
  owner: string,
  search: RecentSearch,
) {
  const entry = valid({ ...search, term: searchQuery(search.term) });
  const before = readRecent(store, owner);
  if (!entry) return before;
  const next = [
    entry,
    ...before.filter((x) => !(x.term === entry.term && x.kind === entry.kind)),
  ].slice(0, recentLimit);
  try {
    store?.setItem(recentKey(owner), JSON.stringify(next));
  } catch {
    // Storage can be full or disabled; the search itself still runs.
  }
  return next;
}
export function clearRecent(store: RecentStore | null, owner: string) {
  try {
    store?.removeItem(recentKey(owner));
  } catch {}
}
/** Browser storage when available. */
export function pageStore(): RecentStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}
/** The route that replays a search. */
export function searchHref(
  kind: SearchKind,
  term: string,
  extra?: URLSearchParams,
) {
  const p = new URLSearchParams({ query: searchQuery(term) });
  extra?.forEach((value, key) => {
    if (key !== "query") p.set(key, value);
  });
  return `/search/${kind}?${p.toString()}`;
}

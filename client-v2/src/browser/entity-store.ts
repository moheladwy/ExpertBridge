import type { FeedPost } from "../contracts/post";
import type { JobPosting } from "../contracts/job";
import { ApiFailure, type Failure } from "./api";
import type { Cursor } from "./posts";
import type { Session } from "./session";

/**
 * One viewer-scoped cache for posts and job postings: the warm feeds, their entities and the
 * detail snapshots. A store belongs to one session generation (or the guest view) of this
 * browser tree; switching accounts, a fresh login with the same UID, or logout replaces it.
 * Feed rows reference entities by ID, so a vote, reply count or application made on a detail
 * page is what the feed shows on Back, and a removed ID is never resurrected by a late page.
 */
export type EntityKind = "post" | "job";
type EntityOf<K extends EntityKind> = K extends "post" ? FeedPost : JobPosting;
type Stamped<T> = { value: T; at: number };
export type FeedStatus = "idle" | "loading" | "error" | "done";
export type FeedState = {
  ids: string[];
  cursor: Cursor | null;
  status: FeedStatus;
  started: boolean;
  order: string;
  scroll: number;
};
export type Snapshot =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "missing" | "denied" }
  | { status: "failed"; failure: Failure };
export type StoreState = {
  post: ReadonlyMap<string, Stamped<FeedPost>>;
  job: ReadonlyMap<string, Stamped<JobPosting>>;
  feeds: Record<EntityKind, FeedState>;
  snapshots: ReadonlyMap<string, Snapshot>;
};
export type Page<K extends EntityKind> = {
  rows: EntityOf<K>[];
  cursor: Cursor | null;
};

/** Unused warm feeds expire like the legacy five-minute RTK Query cache. */
export const warmFor = 5 * 60_000;
const freshFeed = (order: string): FeedState => ({
  ids: [],
  cursor: null,
  status: "idle",
  started: false,
  order,
  scroll: 0,
});

let stores = 0;
export function createEntityStore(now: () => number = Date.now) {
  const id = ++stores;
  const controller = new AbortController();
  // A reset feed ignores pages requested before the reset.
  const epochs: Record<EntityKind, number> = { post: 0, job: 0 };
  const listeners = new Set<() => void>();
  const removed = new Set<string>();
  const pages: Partial<Record<EntityKind, Promise<void>>> = {};
  const reads = new Map<string, Promise<void>>();
  const released: Record<EntityKind, number | null> = { post: null, job: null };
  const users: Record<EntityKind, number> = { post: 0, job: 0 };
  let clock = 0;
  // Observation order, not wall time: two writes in one millisecond still have an order.
  const stamp = () => (clock = Math.max(clock + 1, now()));
  let state: StoreState = {
    post: new Map(),
    job: new Map(),
    feeds: { post: freshFeed("Recommended"), job: freshFeed("Recommended") },
    snapshots: new Map(),
  };
  const key = (kind: EntityKind, id: string) => kind + ":" + id;
  function commit(next: Partial<StoreState>) {
    if (controller.signal.aborted) return;
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }
  function feed(kind: EntityKind, patch: Partial<FeedState>) {
    commit({
      feeds: { ...state.feeds, [kind]: { ...state.feeds[kind], ...patch } },
    });
  }
  function upsert<K extends EntityKind>(
    kind: K,
    rows: EntityOf<K>[],
    at: number,
  ) {
    const map = new Map(state[kind] as Map<string, Stamped<EntityOf<K>>>);
    for (const value of rows) {
      if (removed.has(key(kind, value.id))) continue;
      const known = map.get(value.id);
      // A page that was requested before a newer write never overwrites that write.
      if (!known || known.at <= at) map.set(value.id, { value, at });
    }
    return map;
  }
  function get<K extends EntityKind>(kind: K, id: string) {
    return (state[kind] as ReadonlyMap<string, Stamped<EntityOf<K>>>).get(id)
      ?.value;
  }
  function put<K extends EntityKind>(
    kind: K,
    value: EntityOf<K>,
    at = stamp(),
  ) {
    if (removed.has(key(kind, value.id))) return;
    commit({ [kind]: upsert(kind, [value], at) } as Partial<StoreState>);
  }
  function remove(
    kind: EntityKind,
    id: string,
    status: "missing" | "denied" = "missing",
  ) {
    removed.add(key(kind, id));
    const map = new Map<string, unknown>(state[kind]);
    map.delete(id);
    const snapshots = new Map(state.snapshots);
    snapshots.set(key(kind, id), { status });
    commit({
      [kind]: map,
      snapshots,
      feeds: {
        ...state.feeds,
        [kind]: {
          ...state.feeds[kind],
          ids: state.feeds[kind].ids.filter((x) => x !== id),
        },
      },
    } as Partial<StoreState>);
  }
  return {
    id,
    signal: controller.signal,
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get,
    put,
    remove,
    isRemoved: (kind: EntityKind, id: string) => removed.has(key(kind, id)),
    /**
     * Optimistic local change. Returns a rollback that restores the prior value only while the
     * optimistic value is still current, so a later authoritative write is never undone.
     */
    patch<K extends EntityKind>(
      kind: K,
      id: string,
      change: (value: EntityOf<K>) => EntityOf<K>,
    ) {
      const before = (
        state[kind] as ReadonlyMap<string, Stamped<EntityOf<K>>>
      ).get(id);
      if (!before) return () => {};
      const after = { value: change(before.value), at: stamp() };
      const map = new Map(state[kind] as Map<string, Stamped<EntityOf<K>>>);
      map.set(id, after);
      commit({ [kind]: map } as Partial<StoreState>);
      return () => {
        const current = (
          state[kind] as ReadonlyMap<string, Stamped<EntityOf<K>>>
        ).get(id);
        if (current !== after) return;
        const restore = new Map(
          state[kind] as Map<string, Stamped<EntityOf<K>>>,
        );
        restore.set(id, { value: before.value, at: stamp() });
        commit({ [kind]: restore } as Partial<StoreState>);
      };
    },
    /** Start a feed over, e.g. after publishing; entities and removals are kept. */
    reset(kind: EntityKind) {
      epochs[kind]++;
      delete pages[kind];
      feed(kind, freshFeed(state.feeds[kind].order));
    },
    /** Mark a feed in use; an expired, unused feed starts over. */
    acquire(kind: EntityKind) {
      const last = released[kind];
      if (!users[kind] && last !== null && now() - last > warmFor) {
        epochs[kind]++;
        delete pages[kind];
        feed(kind, freshFeed(state.feeds[kind].order));
      }
      users[kind]++;
      released[kind] = null;
      return () => {
        users[kind]--;
        if (!users[kind]) released[kind] = now();
      };
    },
    setOrder: (kind: EntityKind, order: string) => feed(kind, { order }),
    setScroll: (kind: EntityKind, scroll: number) => {
      // No listeners need a render for a remembered position.
      state = {
        ...state,
        feeds: { ...state.feeds, [kind]: { ...state.feeds[kind], scroll } },
      };
    },
    /**
     * Load the next page. One request at a time per feed; it belongs to the store, not to the
     * component that asked, so an append still lands after the list unmounts.
     */
    loadMore<K extends EntityKind>(
      kind: K,
      load: (cursor: Cursor | null) => Promise<Page<K>>,
    ) {
      const current = state.feeds[kind];
      const pending = pages[kind];
      if (pending) return pending;
      if (current.status === "done") return Promise.resolve();
      const at = stamp();
      const from = current.cursor;
      const epoch = epochs[kind];
      feed(kind, { status: "loading", started: true });
      const run = load(from)
        .then((page) => {
          if (controller.signal.aborted || epoch !== epochs[kind]) return;
          const ids = [...state.feeds[kind].ids];
          for (const row of page.rows)
            if (!removed.has(key(kind, row.id)) && !ids.includes(row.id))
              ids.push(row.id);
          commit({
            [kind]: upsert(kind, page.rows, at),
            feeds: {
              ...state.feeds,
              [kind]: {
                ...state.feeds[kind],
                ids,
                cursor: page.cursor,
                status: page.cursor ? "idle" : "done",
              },
            },
          } as Partial<StoreState>);
        })
        .catch(() => {
          if (epoch === epochs[kind]) feed(kind, { status: "error" });
        })
        .finally(() => {
          if (pages[kind] === run) delete pages[kind];
        });
      pages[kind] = run;
      return run;
    },
    /** One shared, retryable viewer read per resource; missing or denied overrides stale data. */
    read<K extends EntityKind>(
      kind: K,
      id: string,
      load: () => Promise<EntityOf<K>>,
    ) {
      const k = key(kind, id);
      const inflight = reads.get(k);
      if (inflight) return inflight;
      const at = stamp();
      const snapshots = new Map(state.snapshots);
      snapshots.set(k, { status: "loading" });
      commit({ snapshots });
      const run = load()
        .then((value) => {
          if (controller.signal.aborted) return;
          const next = new Map(state.snapshots);
          if (removed.has(k)) {
            next.set(k, { status: "missing" });
            commit({ snapshots: next });
            return;
          }
          next.set(k, { status: "ready" });
          commit({
            [kind]: upsert(kind, [value], at),
            snapshots: next,
          } as Partial<StoreState>);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          const failure: Failure =
            error instanceof ApiFailure ? error.kind : "unavailable";
          if (failure === "missing" || failure === "denied") {
            remove(kind, id, failure);
            return;
          }
          const next = new Map(state.snapshots);
          next.set(k, { status: "failed", failure });
          commit({ snapshots: next });
        })
        .finally(() => {
          if (reads.get(k) === run) reads.delete(k);
        });
      reads.set(k, run);
      return run;
    },
    snapshot: (kind: EntityKind, id: string): Snapshot | undefined =>
      state.snapshots.get(key(kind, id)),
    dispose() {
      controller.abort();
      listeners.clear();
    },
  };
}
export type EntityStore = ReturnType<typeof createEntityStore>;

const guest = Object.freeze({ guest: true });
let current: { owner: object; store: EntityStore } | null = null;
/** The live store, for writes made outside a React tree (e.g. after a form navigates away). */
export function currentEntityStore() {
  return current?.store ?? null;
}
/**
 * The store for this tree's current viewer. Module state is per JS realm, which is one browser
 * tree; the owner object is the session generation (or the guest view), never the UID.
 */
export function entityStore(session: Session | null) {
  const owner = session ?? guest;
  if (current?.owner !== owner) {
    current?.store.dispose();
    const store = createEntityStore();
    current = { owner, store };
    session?.signal.addEventListener(
      "abort",
      () => {
        if (current?.store !== store) return;
        store.dispose();
        current = null;
      },
      { once: true },
    );
  }
  return current.store;
}

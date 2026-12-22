import {
  configureStore,
  createSlice,
  type PayloadAction,
  type UnknownAction,
} from "@reduxjs/toolkit";
import { applyVote, type FeedPost } from "../contracts/post";
import type { JobPosting } from "../contracts/job";
import { ApiFailure, type Failure } from "./api";
import type { Cursor } from "./posts";

/**
 * The viewer cache for posts and job postings: warm feeds, their entities and detail snapshots.
 * It is a Redux Toolkit store created per React tree for one session generation (or the guest
 * view) and passed down by context, never looked up from module state. A store bound to an ended
 * generation ignores every later write, so a late response of one account cannot reach the next.
 *
 * Feed rows reference entities by ID, so a vote, reply count or application made on a detail page
 * is what the feed and search show on Back. Each entity keeps its last server value (`base`) and
 * the optimistic changes still pending over it (`layers`); the shown value is the layers applied
 * in order over the base. A failed write removes only its own layer, so it reverts that change
 * and keeps every other confirmed change made meanwhile (for example a reply count).
 */
export type EntityKind = "post" | "job";
export type EntityOf<K extends EntityKind> = K extends "post"
  ? FeedPost
  : JobPosting;
type Entity = FeedPost | JobPosting;

/** Serializable local changes, applied over a server value. */
export type Change =
  | { type: "vote"; direction: "up" | "down" }
  /** Replies of a post or questions of a job. */
  | { type: "replies"; delta: number }
  /** The viewer applied for this job. */
  | { type: "applied" };

export function applyChange<T extends Entity>(value: T, change: Change): T {
  switch (change.type) {
    case "vote":
      return applyVote(value, change.direction);
    case "replies":
      return "replies" in value
        ? { ...value, replies: Math.max(0, value.replies + change.delta) }
        : { ...value, comments: Math.max(0, value.comments + change.delta) };
    case "applied":
      return "applied" in value ? { ...value, applied: true } : value;
  }
}

/** The fields of a server answer that a confirmed change is about; the rest are not taken. */
export function fieldsOf(change: Change, server: Entity): Partial<Entity> {
  switch (change.type) {
    case "vote":
      return {
        upvotes: server.upvotes,
        downvotes: server.downvotes,
        vote: server.vote,
      };
    case "replies":
      return "replies" in server
        ? { replies: server.replies }
        : { comments: server.comments };
    case "applied":
      return "applied" in server ? { applied: server.applied } : {};
  }
}

type Layer = { id: number; at: number; change: Change };
type Entry<T> = {
  /** The last server value, or a confirmed local change applied to it. */
  base: T;
  /** Observation stamp of the base: an older response never replaces it. */
  at: number;
  /** Pending optimistic changes, oldest first. */
  layers: Layer[];
  /** What every list and detail shows: the layers applied over the base. */
  value: T;
};
export type FeedStatus = "idle" | "loading" | "error" | "done";
export type FeedState = {
  ids: string[];
  cursor: Cursor | null;
  status: FeedStatus;
  started: boolean;
  order: string;
  scroll: number;
  /** A reset feed ignores pages requested before the reset. */
  epoch: number;
};
export type Snapshot =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "missing" | "denied" }
  | { status: "failed"; failure: Failure };
/** Withheld entities: deleted ones forever, revoked ones until a later read proves them again. */
type Hidden = { at: number; permanent: boolean };
// Keep Redux state serializable; prefix arbitrary IDs so they cannot name inherited properties.
const entryKey = (id: string): `entity:${string}` => `entity:${id}`;
const keyOf = (kind: EntityKind, id: string): `${EntityKind}:${string}` =>
  `${kind}:${id}`;
type Entries<T> = Partial<Record<ReturnType<typeof entryKey>, Entry<T>>>;
type ResourceTable<T> = Partial<Record<ReturnType<typeof keyOf>, T>>;
export type StoreState = {
  post: Entries<FeedPost>;
  job: Entries<JobPosting>;
  feeds: Record<EntityKind, FeedState>;
  snapshots: ResourceTable<Snapshot>;
  hidden: ResourceTable<Hidden>;
};
export type Page<K extends EntityKind> = {
  rows: EntityOf<K>[];
  cursor: Cursor | null;
};

/** Unused warm feeds expire like the legacy five-minute RTK Query cache. */
export const warmFor = 5 * 60_000;
const freshFeed = (order: string, epoch = 0): FeedState => ({
  ids: [],
  cursor: null,
  status: "idle",
  started: false,
  order,
  scroll: 0,
  epoch,
});
const initialState = (): StoreState => ({
  post: {},
  job: {},
  feeds: { post: freshFeed("Recommended"), job: freshFeed("Recommended") },
  snapshots: {},
  hidden: {},
});

const entries = (state: StoreState, kind: EntityKind): Entries<Entity> =>
  kind === "post" ? state.post : state.job;
const feedOf = (state: StoreState, kind: EntityKind) =>
  kind === "post" ? state.feeds.post : state.feeds.job;
export function entityValue<K extends EntityKind>(
  state: StoreState,
  kind: K,
  id: string,
) {
  return entries(state, kind)[entryKey(id)]?.value as EntityOf<K> | undefined;
}
const settle = (entry: Entry<Entity>) => {
  entry.value = entry.layers.reduce<Entity>(
    (value, layer) => applyChange(value, layer.change),
    entry.base,
  );
};
/**
 * True when a value observed at `at` may be shown. A deleted entity never is. A revoked one is
 * shown again only by a proof of visibility (this viewer's own read of it) requested after the
 * revocation; list pages and search results never prove it, since they can include it anyway.
 */
function visible(
  state: StoreState,
  kind: EntityKind,
  id: string,
  at: number,
  proves: boolean,
) {
  const hidden = state.hidden[keyOf(kind, id)];
  return !hidden || (!hidden.permanent && proves && hidden.at < at);
}
function receive(
  state: StoreState,
  kind: EntityKind,
  rows: readonly Entity[],
  at: number,
  proves = false,
) {
  const map = entries(state, kind);
  for (const row of rows) {
    if (!visible(state, kind, row.id, at, proves)) continue;
    Reflect.deleteProperty(state.hidden, keyOf(kind, row.id));
    const known = map[entryKey(row.id)];
    if (!known) {
      map[entryKey(row.id)] = { base: row, at, layers: [], value: row };
      continue;
    }
    // A response requested before a newer write never overwrites that write.
    if (known.at > at) continue;
    known.base = row;
    known.at = at;
    // A server value requested after a change was made already answers for it.
    known.layers = known.layers.filter((layer) => layer.at > at);
    settle(known);
  }
}
function withhold(
  state: StoreState,
  kind: EntityKind,
  id: string,
  at: number,
  status: "missing" | "denied",
  permanent: boolean,
) {
  state.hidden[keyOf(kind, id)] = {
    at,
    permanent: permanent || !!state.hidden[keyOf(kind, id)]?.permanent,
  };
  Reflect.deleteProperty(entries(state, kind), entryKey(id));
  state.snapshots[keyOf(kind, id)] = { status };
  const feed = feedOf(state, kind);
  feed.ids = feed.ids.filter((x) => x !== id);
}

const slice = createSlice({
  name: "entities",
  initialState,
  reducers: {
    received(
      state,
      a: PayloadAction<{
        kind: EntityKind;
        rows: Entity[];
        at: number;
        proves?: boolean;
      }>,
    ) {
      const { kind, rows, at, proves } = a.payload;
      receive(state, kind, rows, at, proves);
    },
    layered(
      state,
      a: PayloadAction<{ kind: EntityKind; id: string; layer: Layer }>,
    ) {
      const entry = entries(state, a.payload.kind)[entryKey(a.payload.id)];
      if (!entry) return;
      entry.layers.push(a.payload.layer);
      settle(entry);
    },
    unlayered(
      state,
      a: PayloadAction<{ kind: EntityKind; id: string; layer: number }>,
    ) {
      const entry = entries(state, a.payload.kind)[entryKey(a.payload.id)];
      if (!entry) return;
      entry.layers = entry.layers.filter((l) => l.id !== a.payload.layer);
      settle(entry);
    },
    confirmed(
      state,
      a: PayloadAction<{
        kind: EntityKind;
        id: string;
        layer: number;
        fields: Partial<Entity>;
        at: number;
      }>,
    ) {
      // A write answered with a whole DTO: only the fields that write is about are taken from
      // it; its layer becomes part of the base, and every other confirmed change is kept.
      const { kind, id, layer, fields, at } = a.payload;
      const entry = entries(state, kind)[entryKey(id)];
      if (!entry) return;
      entry.base = { ...entry.base, ...fields } as Entity;
      entry.at = Math.max(entry.at, at);
      entry.layers = entry.layers.filter((l) => l.id !== layer);
      settle(entry);
    },
    adjusted(
      state,
      a: PayloadAction<{
        kind: EntityKind;
        id: string;
        change: Change;
        at: number;
      }>,
    ) {
      // A confirmed change with no server value to show: absent entities are left alone.
      const entry = entries(state, a.payload.kind)[entryKey(a.payload.id)];
      if (!entry) return;
      entry.base = applyChange(entry.base, a.payload.change);
      entry.at = Math.max(entry.at, a.payload.at);
      settle(entry);
    },
    withheld(
      state,
      a: PayloadAction<{
        kind: EntityKind;
        id: string;
        at: number;
        status: "missing" | "denied";
        permanent: boolean;
      }>,
    ) {
      const { kind, id, at, status, permanent } = a.payload;
      withhold(state, kind, id, at, status, permanent);
    },
    feedReset(state, a: PayloadAction<EntityKind>) {
      const feed = feedOf(state, a.payload);
      const next = freshFeed(feed.order, feed.epoch + 1);
      if (a.payload === "post") state.feeds.post = next;
      else state.feeds.job = next;
    },
    ordered(state, a: PayloadAction<{ kind: EntityKind; order: string }>) {
      feedOf(state, a.payload.kind).order = a.payload.order;
    },
    scrolled(state, a: PayloadAction<{ kind: EntityKind; scroll: number }>) {
      feedOf(state, a.payload.kind).scroll = a.payload.scroll;
    },
    pageStarted(state, a: PayloadAction<EntityKind>) {
      const feed = feedOf(state, a.payload);
      feed.status = "loading";
      feed.started = true;
    },
    pageLoaded(
      state,
      a: PayloadAction<{
        kind: EntityKind;
        epoch: number;
        rows: Entity[];
        cursor: Cursor | null;
        at: number;
      }>,
    ) {
      const { kind, epoch, rows, cursor, at } = a.payload;
      const feed = feedOf(state, kind);
      if (feed.epoch !== epoch) return;
      receive(state, kind, rows, at);
      const map = entries(state, kind);
      for (const row of rows)
        if (map[entryKey(row.id)] && !feed.ids.includes(row.id))
          feed.ids.push(row.id);
      feed.cursor = cursor;
      feed.status = cursor ? "idle" : "done";
    },
    pageFailed(state, a: PayloadAction<{ kind: EntityKind; epoch: number }>) {
      const feed = feedOf(state, a.payload.kind);
      if (feed.epoch === a.payload.epoch) feed.status = "error";
    },
    readStarted(state, a: PayloadAction<{ kind: EntityKind; id: string }>) {
      state.snapshots[keyOf(a.payload.kind, a.payload.id)] = {
        status: "loading",
      };
    },
    readLoaded(
      state,
      a: PayloadAction<{ kind: EntityKind; value: Entity; at: number }>,
    ) {
      const { kind, value, at } = a.payload;
      // This viewer's own read of the entity is the proof of visibility.
      if (!visible(state, kind, value.id, at, true)) {
        // Withheld after this read was requested: keep it withheld.
        if (state.snapshots[keyOf(kind, value.id)]?.status === "loading")
          state.snapshots[keyOf(kind, value.id)] = {
            status: state.hidden[keyOf(kind, value.id)]?.permanent
              ? "missing"
              : "denied",
          };
        return;
      }
      receive(state, kind, [value], at, true);
      state.snapshots[keyOf(kind, value.id)] = { status: "ready" };
    },
    readFailed(
      state,
      a: PayloadAction<{ kind: EntityKind; id: string; failure: Failure }>,
    ) {
      state.snapshots[keyOf(a.payload.kind, a.payload.id)] = {
        status: "failed",
        failure: a.payload.failure,
      };
    },
  },
});
const act = slice.actions;

export type EntityStoreOptions = {
  now?: () => number;
  /** The session generation this store belongs to; once it ends, every write is ignored. */
  signal?: AbortSignal;
};

let stores = 0;
export function createEntityStore({
  now = Date.now,
  signal,
}: EntityStoreOptions = {}) {
  const id = ++stores;
  const controller = new AbortController();
  const ended = () => controller.signal.aborted || !!signal?.aborted;
  const redux = configureStore({
    reducer: slice.reducer,
    devTools: false,
  });
  const listeners = new Set<() => void>();
  const pages = new Map<EntityKind, Promise<void>>();
  const reads = new Map<string, Promise<void>>();
  const leases = {
    post: { users: 0, released: null as number | null },
    job: { users: 0, released: null as number | null },
  };
  let clock = 0;
  let layers = 0;
  // Observation order, not wall time: two writes in one millisecond still have an order.
  const stamp = () => (clock = Math.max(clock + 1, now()));
  // A remembered scroll position needs no render.
  let quiet = false;
  redux.subscribe(() => {
    if (quiet) return;
    for (const listener of listeners) listener();
  });
  function run(action: UnknownAction) {
    if (ended()) return;
    quiet = act.scrolled.match(action);
    try {
      redux.dispatch(action);
    } finally {
      quiet = false;
    }
  }
  const state = () => redux.getState();
  function get<K extends EntityKind>(kind: K, id: string) {
    return entityValue(state(), kind, id);
  }
  /** Withhold an entity everywhere: lists, search, detail and snapshot. */
  function withhold(
    kind: EntityKind,
    id: string,
    status: "missing" | "denied",
    permanent: boolean,
  ) {
    run(act.withheld({ kind, id, at: stamp(), status, permanent }));
  }
  return {
    id,
    signal: controller.signal,
    getState: state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get,
    /** Store server values (a mutation result or a list of search results). */
    put<K extends EntityKind>(kind: K, value: EntityOf<K> | EntityOf<K>[]) {
      run(
        act.received({
          kind,
          rows: Array.isArray(value) ? value : [value],
          at: stamp(),
        }),
      );
    },
    /**
     * Start a read of several entities (a search). Its answer is stored as of now, so a write
     * made while it was in flight wins, and an entity withheld meanwhile stays withheld.
     */
    begin<K extends EntityKind>(kind: K) {
      const at = stamp();
      return (rows: EntityOf<K>[]) => {
        run(act.received({ kind, rows, at }));
      };
    },
    /** A deleted entity: gone everywhere, and no page or read in flight can bring it back. */
    remove(
      kind: EntityKind,
      id: string,
      status: "missing" | "denied" = "missing",
    ) {
      withhold(kind, id, status, true);
    },
    /**
     * Visibility was revoked: withhold the entity from every list, search result and detail in
     * one operation. No page or search result brings it back (they can include hidden content);
     * only this viewer's own read of it requested afterwards proves it visible again.
     */
    evict(kind: EntityKind, id: string) {
      withhold(kind, id, "denied", false);
    },
    /**
     * Store a value whose visibility this viewer has just proved (a visibility check made after
     * any revocation); this lifts the revocation. Deleted entities stay deleted.
     */
    admit<K extends EntityKind>(kind: K, value: EntityOf<K>) {
      run(act.received({ kind, rows: [value], at: stamp(), proves: true }));
    },
    isRemoved: (kind: EntityKind, id: string) =>
      !!state().hidden[keyOf(kind, id)],
    /**
     * Optimistic change. Returns an undo that removes only this change, rebased over whatever
     * happened since: other confirmed changes stay, and a newer server value already replaced it.
     * `undo.confirm(server)` settles it from the write's answer, taking only the fields this
     * change is about (a vote's counts and state): a reply count or an application confirmed
     * while the write was in flight is never replaced by the answer's older copy of them.
     */
    optimistic<K extends EntityKind>(kind: K, id: string, change: Change) {
      const pending = { id: ++layers, at: 0, change };
      const undo = Object.assign(
        () => {
          run(act.unlayered({ kind, id, layer: pending.id }));
        },
        {
          confirm(server: EntityOf<K>) {
            run(
              act.confirmed({
                kind,
                id,
                layer: pending.id,
                fields: fieldsOf(change, server),
                at: stamp(),
              }),
            );
          },
        },
      );
      if (!get(kind, id)) return undo;
      pending.at = stamp();
      run(act.layered({ kind, id, layer: pending }));
      return undo;
    },
    /**
     * A confirmed change the server answered without a value (a reply was posted, an application
     * sent). An entity this viewer has not loaded is left alone; that is not a failure.
     */
    adjust(kind: EntityKind, id: string, change: Change) {
      run(act.adjusted({ kind, id, change, at: stamp() }));
    },
    /** Start a feed over, e.g. after publishing; entities and removals are kept. */
    reset(kind: EntityKind) {
      pages.delete(kind);
      run(act.feedReset(kind));
    },
    /** Mark a feed in use; an expired, unused feed starts over. */
    acquire(kind: EntityKind) {
      const lease = kind === "post" ? leases.post : leases.job;
      if (
        !lease.users &&
        lease.released !== null &&
        now() - lease.released > warmFor
      ) {
        pages.delete(kind);
        run(act.feedReset(kind));
      }
      lease.users++;
      lease.released = null;
      return () => {
        lease.users--;
        if (!lease.users) lease.released = now();
      };
    },
    setOrder: (kind: EntityKind, order: string) => {
      run(act.ordered({ kind, order }));
    },
    setScroll: (kind: EntityKind, scroll: number) => {
      run(act.scrolled({ kind, scroll }));
    },
    /**
     * Load the next page. One request at a time per feed; it belongs to the store, not to the
     * component that asked, so an append still lands after the list unmounts.
     */
    loadMore<K extends EntityKind>(
      kind: K,
      load: (cursor: Cursor | null) => Promise<Page<K>>,
    ) {
      const pending = pages.get(kind);
      if (pending) return pending;
      const current = feedOf(state(), kind);
      if (current.status === "done" || ended()) return Promise.resolve();
      const at = stamp();
      const epoch = current.epoch;
      run(act.pageStarted(kind));
      const request = load(current.cursor)
        .then((page) => {
          run(
            act.pageLoaded({
              kind,
              epoch,
              rows: page.rows,
              cursor: page.cursor,
              at,
            }),
          );
        })
        .catch(() => {
          run(act.pageFailed({ kind, epoch }));
        })
        .finally(() => {
          if (pages.get(kind) === request) pages.delete(kind);
        });
      pages.set(kind, request);
      return request;
    },
    /** One shared, retryable viewer read per resource; missing or denied overrides stale data. */
    read<K extends EntityKind>(
      kind: K,
      id: string,
      load: () => Promise<EntityOf<K>>,
    ) {
      const k = keyOf(kind, id);
      const inflight = reads.get(k);
      if (inflight) return inflight;
      const at = stamp();
      run(act.readStarted({ kind, id }));
      const request = load()
        .then((value) => {
          run(act.readLoaded({ kind, value, at }));
        })
        .catch((error: unknown) => {
          const failure: Failure =
            error instanceof ApiFailure ? error.kind : "unavailable";
          if (failure === "missing") withhold(kind, id, "missing", true);
          else if (failure === "denied") withhold(kind, id, "denied", false);
          else run(act.readFailed({ kind, id, failure }));
        })
        .finally(() => {
          if (reads.get(k) === request) reads.delete(k);
        });
      reads.set(k, request);
      return request;
    },
    snapshot: (kind: EntityKind, id: string): Snapshot | undefined =>
      state().snapshots[keyOf(kind, id)],
    dispose() {
      controller.abort();
      listeners.clear();
    },
  };
}
export type EntityStore = ReturnType<typeof createEntityStore>;

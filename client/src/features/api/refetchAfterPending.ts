import type { ThunkAction, UnknownAction } from "@reduxjs/toolkit";
import { apiSlice } from "./apiSlice";
import { sessionToken, type StoreApi } from "./session";

/**
 * Helpers that re-read a cache entry only after the read already running for it settles.
 *
 * Every registry here is keyed by the RTK lifecycle `dispatch` (the object handed to `queryFn`,
 * `onQueryStarted` and `onCacheEntryAdded`), which is not `store.dispatch`. Always call these helpers
 * with a lifecycle API object; `store.dispatch` misses every registry.
 *
 * Endpoints are addressed by name through `apiSlice` only: importing a feature slice here would create
 * an import cycle while `injectEndpoints` runs.
 */

type Dispatch = StoreApi["dispatch"];
/** Identifies one cache-entry lifecycle (one `onCacheEntryAdded` run). */
export type Lifecycle = object;

const getOrCreate = <K extends object, V>(map: WeakMap<K, V>, key: K, create: () => V): V => {
	let value = map.get(key);
	if (value === undefined) {
		value = create();
		map.set(key, value);
	}
	return value;
};

/** The registry key of one cache entry: endpoint name plus serialized argument. */
export const entryKey = (endpoint: string, arg: unknown) => `${endpoint}(${JSON.stringify(arg ?? null)})`;

/** What awaiting a dispatched `initiate` yields (a subset of RTK's query result). */
export interface ReadResult {
	isSuccess: boolean;
	data?: unknown;
}

interface ReadRequest extends PromiseLike<ReadResult> {
	requestId: string;
}

/** The subset of a query endpoint's cache-entry state the helpers read. */
export interface CacheEntry {
	status: string;
	requestId?: string;
	data?: unknown;
}

/** The subset of an injected query endpoint the helpers use, independent of its argument and result types. */
export interface CacheEndpoint {
	select: (arg: unknown) => (state: unknown) => CacheEntry;
	initiate: (
		arg: unknown,
		options: { subscribe: boolean; forceRefetch: boolean },
	) => ThunkAction<ReadRequest, unknown, unknown, UnknownAction>;
}

/**
 * The injected endpoint with this name. Only own properties are considered, so a name can never resolve to
 * something inherited from `Object.prototype`. An unknown name throws, as indexing it did.
 */
export const cacheEndpoint = (name: string): CacheEndpoint => {
	const descriptor = Object.getOwnPropertyDescriptor(apiSlice.endpoints, name);
	if (!descriptor) throw new TypeError(`Unknown endpoint: ${name}`);
	return descriptor.value as CacheEndpoint;
};

// ---------- lifecycle tokens ----------

const lifecycles = new WeakMap<Dispatch, Map<string, Lifecycle>>();

/** Records a new lifecycle as the owner of this entry. Call before the lifecycle's first `await`. */
export const claimLifecycle = (api: StoreApi, endpoint: string, arg: unknown): Lifecycle => {
	const lifecycle: Lifecycle = {};
	getOrCreate(lifecycles, api.dispatch, () => new Map<string, Lifecycle>()).set(entryKey(endpoint, arg), lifecycle);
	return lifecycle;
};

/** Forgets the owner, but only if the entry still belongs to this lifecycle (a replacement may own it now). */
export const releaseLifecycle = (api: StoreApi, endpoint: string, arg: unknown, lifecycle: Lifecycle) => {
	const owners = lifecycles.get(api.dispatch);
	const key = entryKey(endpoint, arg);
	if (owners?.get(key) === lifecycle) owners.delete(key);
};

// ---------- in-flight reads ----------

interface InflightRead {
	requestId: string;
	settled: Promise<void>;
	/** How this request ended. The cache entry may already show a later read by the time a caller looks. */
	outcome: Promise<ReadResult>;
}

const inflight = new WeakMap<Dispatch, Map<string, InflightRead>>();

/**
 * Registers a read of this entry from its `onQueryStarted`. RTK's running-query map can miss a pending
 * read (a replacement entry started while the old entry's request was still tracked), so waiting relies
 * on this registry first.
 */
export const trackInflightRead = (
	api: { dispatch: Dispatch; requestId: string; queryFulfilled: Promise<{ data: unknown }> },
	endpoint: string,
	arg: unknown,
) => {
	const reads = getOrCreate(inflight, api.dispatch, () => new Map<string, InflightRead>());
	const key = entryKey(endpoint, arg);
	let done!: () => void;
	const outcome = api.queryFulfilled.then(
		({ data }): ReadResult => ({ isSuccess: true, data }),
		(): ReadResult => ({ isSuccess: false }),
	);
	const read: InflightRead = {
		requestId: api.requestId,
		settled: new Promise<void>((resolve) => { done = resolve; }),
		outcome,
	};
	reads.set(key, read);
	void outcome.then(() => {
		if (reads.get(key) === read) reads.delete(key);
		done();
	});
};

const nextTurn = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

// ---------- refetchAfterPending ----------

interface Slot {
	token: string;
	lifecycle?: Lifecycle;
	/** Told the request id of every read the loop sends; the last one is the read whose result is returned. */
	onSend: Set<(requestId: string) => void>;
	dirty: boolean;
	loop: Promise<ReadResult | undefined> | null;
}

const slots = new WeakMap<Dispatch, Map<string, Slot>>();

/**
 * Sends a fresh read of `endpoint(arg)` that starts after every read already pending for that entry.
 *
 * - A forced `initiate` while the key is pending would join the running request, so the loop first waits
 *   for the entry's own pending read (registered from `onQueryStarted`, RTK's running thunk, or a pending
 *   substate), and waits again while a read started by anyone else is pending.
 * - Triggers that arrive before the read is sent coalesce; a trigger after the send causes exactly one
 *   trailing read. `dirty` is cleared only once a new request has really started.
 * - The loop stops (resolving to `undefined`) when the session resets or, with `lifecycle`, when this
 *   lifecycle no longer owns the entry, so a removed or replaced entry is never re-created or overwritten.
 *
 * Each caller gets the loop promise: the result of a read sent after its trigger, or `undefined`. `onSend`
 * is told the request id of each read sent for it; the last one is the read whose result is returned.
 */
export function refetchAfterPending(
	api: StoreApi,
	endpoint: string,
	arg: unknown,
	{ lifecycle, onSend }: { lifecycle?: Lifecycle; onSend?: (requestId: string) => void } = {},
): Promise<ReadResult | undefined> {
	const { dispatch, getState } = api;
	const target = cacheEndpoint(endpoint);
	const key = entryKey(endpoint, arg);
	const bySlot = getOrCreate(slots, dispatch, () => new Map<string, Slot>());
	const token = sessionToken(api);
	const entry = () => target.select(arg)(getState());
	const live = () => sessionToken(api) === token && (!lifecycle ||
		(lifecycles.get(dispatch)?.get(key) === lifecycle && entry().status !== "uninitialized"));
	const pendingRead = (): PromiseLike<unknown> | undefined =>
		inflight.get(dispatch)?.get(key)?.settled
		?? dispatch(apiSlice.util.getRunningQueryThunk(endpoint as never, arg as never))
		?? (entry().status === "pending" ? nextTurn() : undefined);

	if (!live()) return Promise.resolve(undefined);
	let found = bySlot.get(key);
	if (!found || found.token !== token || found.lifecycle !== lifecycle) {
		found = { token, lifecycle, onSend: new Set(), dirty: false, loop: null };
		bySlot.set(key, found);
	}
	const slot = found;
	if (onSend) slot.onSend.add(onSend);
	slot.dirty = true;
	slot.loop ??= (async () => {
		let last: ReadResult | undefined;
		try {
			while (slot.dirty) {
				for (let pending = pendingRead(); pending; pending = pendingRead()) {
					await pending;
					if (!live()) return undefined;
				}
				if (!live()) return undefined;
				const request = dispatch(target.initiate(arg, { subscribe: false, forceRefetch: true }));
				// A skipped initiate means another read of this entry is pending: wait for it, then try again.
				if (entry().requestId !== request.requestId) continue;
				slot.dirty = false;
				for (const notify of slot.onSend) notify(request.requestId);
				// Prefer this request's own outcome: awaiting `request` reports the entry's state when it settles,
				// which is already `pending` if another read of the entry started in between.
				const own = inflight.get(dispatch)?.get(key);
				last = own?.requestId === request.requestId ? await own.outcome : await request;
				if (!live()) return undefined;
			}
			return last;
		} finally {
			slot.loop = null;
			if (bySlot.get(key) === slot) bySlot.delete(key);
		}
	})();
	return slot.loop;
}

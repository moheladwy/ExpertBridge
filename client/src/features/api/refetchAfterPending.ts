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

const endpoints = apiSlice.endpoints as unknown as Record<string, {
	select: (arg: unknown) => (state: unknown) => { status: string; requestId?: string };
	initiate: (arg: unknown, options: { subscribe: boolean; forceRefetch: boolean }) => Promise<any> & { requestId: string };
}>;

// ---------- lifecycle tokens ----------

const lifecycles = new WeakMap<Dispatch, Map<string, Lifecycle>>();

/** Records a new lifecycle as the owner of this entry. Call before the lifecycle's first `await`. */
export const claimLifecycle = (api: StoreApi, endpoint: string, arg: unknown): Lifecycle => {
	const lifecycle: Lifecycle = {};
	getOrCreate(lifecycles, api.dispatch, () => new Map()).set(entryKey(endpoint, arg), lifecycle);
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
}

const inflight = new WeakMap<Dispatch, Map<string, InflightRead>>();

/**
 * Registers a read of this entry from its `onQueryStarted`. RTK's running-query map can miss a pending
 * read (a replacement entry started while the old entry's request was still tracked), so waiting relies
 * on this registry first.
 */
export const trackInflightRead = (
	api: { dispatch: Dispatch; requestId: string; queryFulfilled: Promise<unknown> },
	endpoint: string,
	arg: unknown,
) => {
	const reads = getOrCreate(inflight, api.dispatch, () => new Map());
	const key = entryKey(endpoint, arg);
	let done!: () => void;
	const read: InflightRead = { requestId: api.requestId, settled: new Promise<void>((resolve) => { done = resolve; }) };
	reads.set(key, read);
	const finish = () => {
		if (reads.get(key) === read) reads.delete(key);
		done();
	};
	api.queryFulfilled.then(finish, finish);
};

const nextTurn = () => new Promise<void>((resolve) => { setTimeout(resolve, 0); });

// ---------- refetchAfterPending ----------

interface Slot {
	token: string;
	lifecycle?: Lifecycle;
	dirty: boolean;
	loop: Promise<any> | null;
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
 * Each caller gets the loop promise: the result of a read sent after its trigger, or `undefined`.
 */
export function refetchAfterPending(
	api: StoreApi,
	endpoint: string,
	arg: unknown,
	{ lifecycle }: { lifecycle?: Lifecycle } = {},
): Promise<any> {
	const { dispatch, getState } = api;
	const key = entryKey(endpoint, arg);
	const bySlot = getOrCreate(slots, dispatch, () => new Map());
	const token = sessionToken(api);
	const entry = () => endpoints[endpoint].select(arg)(getState());
	const live = () => sessionToken(api) === token && (!lifecycle ||
		(lifecycles.get(dispatch)?.get(key) === lifecycle && entry().status !== "uninitialized"));
	const pendingRead = (): Promise<unknown> | undefined =>
		inflight.get(dispatch)?.get(key)?.settled
		?? dispatch(apiSlice.util.getRunningQueryThunk(endpoint as never, arg as never))
		?? (entry().status === "pending" ? nextTurn() : undefined);

	if (!live()) return Promise.resolve(undefined);
	let found = bySlot.get(key);
	if (!found || found.token !== token || found.lifecycle !== lifecycle) {
		found = { token, lifecycle, dirty: false, loop: null };
		bySlot.set(key, found);
	}
	const slot = found;
	slot.dirty = true;
	slot.loop ??= (async () => {
		let last: any;
		try {
			while (slot.dirty) {
				for (let pending = pendingRead(); pending; pending = pendingRead()) {
					await pending;
					if (!live()) return undefined;
				}
				if (!live()) return undefined;
				const request = dispatch(endpoints[endpoint].initiate(arg, { subscribe: false, forceRefetch: true }));
				// A skipped initiate means another read of this entry is pending: wait for it, then try again.
				if (entry().requestId !== request.requestId) continue;
				slot.dirty = false;
				last = await request;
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

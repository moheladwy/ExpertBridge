import type { BaseQueryApi, FetchArgs } from "@reduxjs/toolkit/query";
import { apiSlice } from "./apiSlice";
import { sessionToken, type StoreApi } from "./session";
import { entryKey, refetchAfterPending, trackInflightRead } from "./refetchAfterPending";

/**
 * Optimistic votes and edits that survive overlapping requests, late failures and stale reads.
 *
 * - Requests for one entity and operation are sent one at a time (`serializedQueryFn`), so successful
 *   responses arrive in the order the server applied them.
 * - Each entity/operation has a group: the server-confirmed values of the fields it touched plus the intents
 *   still pending. The display is the intents folded over the confirmed values, so a late failure drops only
 *   its own intent instead of replaying inverse patches over newer state.
 * - Every cached copy (feeds, details, search results, comment lists and replies) is patched, and every read
 *   of those copies re-applies active overlays and post-drain guards when it lands.
 * - A failure never proves the server did not commit, so any failed group ends with an authoritative re-read.
 *
 * All registries are keyed by the RTK lifecycle `dispatch` (shared by `queryFn`, `onQueryStarted` and
 * `onCacheEntryAdded`), which isolates stores. Endpoints are addressed by name through `apiSlice` only.
 */

export type EntityKind = "jobPosting" | "post" | "comment";
type Operation = "vote" | "edit";
export type GroupKey = `${EntityKind}:${Operation}:${string}`;
type Row = Record<string, any>;
type Values = Record<string, unknown>;
type Dispatch = StoreApi["dispatch"];

const getOrCreate = <K extends object, V>(map: WeakMap<K, V>, key: K, create: () => V): V => {
	let value = map.get(key);
	if (value === undefined) {
		value = create();
		map.set(key, value);
	}
	return value;
};

// ---------- 1. per-key serialization ----------

type BoundBaseQuery = (arg: string | FetchArgs) => any;
const chains = new WeakMap<Dispatch, Map<GroupKey, Promise<unknown>>>();

/**
 * A `queryFn` that sends same-key requests one at a time; other keys are not blocked. `onQueryStarted` still
 * runs at once for a queued request, so the optimistic display is immediate. `transform` replaces
 * `transformResponse`, which RTK does not apply to `queryFn` results.
 */
export const serializedQueryFn = <A, R, T>(
	keyOf: (arg: A) => GroupKey,
	requestOf: (arg: A) => FetchArgs,
	transform: (response: R) => T,
) =>
	(arg: A, api: BaseQueryApi, _extraOptions: unknown, baseQuery: BoundBaseQuery): Promise<any> => {
		const byKey = getOrCreate(chains, api.dispatch, () => new Map());
		const key = keyOf(arg);
		const run = async () => {
			// A reset (or a manual abort) while queued: never send.
			if (api.signal.aborted) return { error: { status: "CUSTOM_ERROR", error: "aborted before send" } };
			const result = await baseQuery(requestOf(arg));
			return result.error
				? { error: result.error, meta: result.meta }
				: { data: transform(result.data as R), meta: result.meta };
		};
		const next = (byKey.get(key) ?? Promise.resolve()).then(run, run);
		const tail = next.then(() => undefined, () => undefined);
		byKey.set(key, tail);
		void tail.then(() => {
			if (byKey.get(key) === tail) byKey.delete(key);
		});
		return next;
	};

// ---------- locator table ----------

type Visit = (row: Row, suffix: string, page?: unknown) => void;
interface Copy {
	endpoint: string;
	/** Visits every row (and nested reply) of the cached data. `suffix` tells occurrences of one id apart. */
	rows: (data: any, visit: Visit) => void;
}

const pages = (key: string) => (data: any, visit: Visit) => {
	data?.pages?.forEach((page: any, index: number) => {
		// The page param, not the index, keeps the key stable when a page is prepended.
		const param = JSON.stringify(data.pageParams?.[index] ?? index);
		page?.[key]?.forEach((row: Row, position: number) => visit(row, `#${param}#${position}`, page));
	});
};
const root = (withReplies: boolean) => (data: any, visit: Visit) => {
	if (!data || typeof data !== "object" || Array.isArray(data)) return;
	visit(data, "");
	if (withReplies) data.replies?.forEach((reply: Row) => visit(reply, ""));
};
const list = (data: any, visit: Visit) => {
	if (!Array.isArray(data)) return;
	for (const row of data) {
		visit(row, "");
		row?.replies?.forEach((reply: Row) => visit(reply, ""));
	}
};
const entities = (data: any, visit: Visit) => {
	for (const row of Object.values<Row>(data?.entities ?? {})) visit(row, "");
};

/** Every cached copy that can show an entity's vote or edit fields. The detail endpoint comes first. */
const COPIES: Record<EntityKind, Copy[]> = {
	jobPosting: [
		{ endpoint: "getJobPosting", rows: root(false) },
		{ endpoint: "getJobsCursor", rows: pages("jobPostings") },
		{ endpoint: "searchJobPosts", rows: entities },
	],
	post: [
		{ endpoint: "getPost", rows: root(false) },
		{ endpoint: "getPostsCursor", rows: pages("posts") },
		{ endpoint: "searchPosts", rows: entities },
	],
	comment: [
		{ endpoint: "getComment", rows: root(true) },
		{ endpoint: "getCommentsByPostId", rows: list },
		{ endpoint: "getCommentsByJobPostingId", rows: list },
		{ endpoint: "getCommentsByUserId", rows: list },
	],
};

/** Viewer-relative detail reads used as the authoritative source after a failure. */
const DETAIL: Record<EntityKind, string> = { jobPosting: "getJobPosting", post: "getPost", comment: "getComment" };

export const VOTE_FIELDS = ["upvotes", "downvotes", "isUpvoted", "isDownvoted"] as const;
const EDIT_FIELDS: Record<EntityKind, readonly string[]> = {
	jobPosting: ["title", "content", "budget", "area"],
	post: ["title", "content"],
	comment: ["content"],
};

const util = apiSlice.util as any;
const endpoints = apiSlice.endpoints as any;

const occurrenceKey = (kind: EntityKind, id: string, copyKey: string, suffix: string) =>
	`${kind}:${id}@${copyKey}${suffix}`;

interface Located {
	copy: Copy;
	arg: unknown;
	copyKey: string;
	data: any;
}

/** Copies of this kind that currently hold data. */
const locate = (api: StoreApi, kind: EntityKind): Located[] => {
	const state = api.getState();
	const found: Located[] = [];
	for (const copy of COPIES[kind]) {
		const args: unknown[] = util.selectCachedArgsForQuery(state, copy.endpoint) ?? [];
		for (const arg of args) {
			const data = endpoints[copy.endpoint].select(arg)(state).data;
			if (data !== undefined) found.push({ copy, arg, data, copyKey: entryKey(copy.endpoint, arg) });
		}
	}
	return found;
};

const pick = (fields: Iterable<string>, from: Row | undefined): Values => {
	const picked: Values = {};
	if (!from) return picked;
	for (const field of fields) if (from[field] !== undefined) picked[field] = from[field];
	return picked;
};
const sameFields = (fields: Iterable<string>, a: Row, b: Values) => [...fields].every((field) => Object.is(a[field], b[field]));

// ---------- 2-3. registry, groups, intents ----------

export type Intent =
	| { type: "vote"; direction: "up" | "down" }
	| { type: "edit"; values: Values };

interface Group {
	key: GroupKey;
	kind: EntityKind;
	id: string;
	token: string;
	epoch: number;
	/** Only grows over the group's lifetime. */
	touched: Set<string>;
	/** Group-level server truth for touched fields. */
	confirmed: Values;
	intents: Array<{ requestId: string; intent: Intent }>;
	/** One restore point per row occurrence. */
	preimages: Map<string, Values>;
	anySucceeded: boolean;
	anyFailed: boolean;
}

/** Values to re-assert on reads that started before `drainSeq` (they may carry pre-commit data). */
interface Guard {
	kind: EntityKind;
	id: string;
	values: Values;
	drainSeq: number;
}

interface Registry {
	token: string;
	groups: Map<GroupKey, Group>;
	epochs: Map<GroupKey, number>;
	/** Every guard, in installation order; later guards win. */
	guards: Guard[];
	/** Start sequence of every tracked read in flight, by request id. */
	reads: Map<string, number>;
	seq: number;
	/** The fields the helper last wrote into each row occurrence (overlay, rollback, reconcile or guard). */
	written: Map<string, Values>;
}

const registries = new WeakMap<Dispatch, Registry>();

/** The registry of this store's current session; a reset starts a fresh one. */
const registry = (api: StoreApi): Registry => {
	const token = sessionToken(api);
	let reg = registries.get(api.dispatch);
	if (!reg || reg.token !== token) {
		reg = { token, groups: new Map(), epochs: new Map(), guards: [], reads: new Map(), seq: 0, written: new Map() };
		registries.set(api.dispatch, reg);
	}
	return reg;
};

const applyVote = (state: Values, direction: "up" | "down"): Values => {
	const [mine, mineFlag, other, otherFlag] = direction === "up"
		? ["upvotes", "isUpvoted", "downvotes", "isDownvoted"]
		: ["downvotes", "isDownvoted", "upvotes", "isUpvoted"];
	const count = (field: string) => Number(state[field] ?? 0);
	// toggle
	if (state[mineFlag]) return { ...state, [mine]: count(mine) - 1, [mineFlag]: false };
	// change opposites
	if (state[otherFlag])
		return { ...state, [other]: count(other) - 1, [otherFlag]: false, [mine]: count(mine) + 1, [mineFlag]: true };
	// new vote
	return { ...state, [mine]: count(mine) + 1, [mineFlag]: true };
};

const apply = (state: Values, intent: Intent): Values =>
	intent.type === "vote" ? applyVote(state, intent.direction) : { ...state, ...intent.values };

const display = (group: Group): Values =>
	pick(group.touched, group.intents.reduce((state, { intent }) => apply(state, intent), pick(group.touched, group.confirmed)));

/**
 * Writes into the rows of one cached copy. `valuesFor` returns the values for one occurrence, or undefined to
 * leave it. Every write is recorded as that occurrence's last helper-written values.
 */
const writeCopy = (
	api: StoreApi,
	reg: Registry,
	kind: EntityKind,
	located: Pick<Located, "copy" | "arg" | "copyKey">,
	valuesFor: (id: string, key: string, row: Row) => Values | undefined,
) => {
	api.dispatch(util.updateQueryData(located.copy.endpoint, located.arg, (draft: any) => {
		located.copy.rows(draft, (row, suffix) => {
			if (typeof row?.id !== "string") return;
			const key = occurrenceKey(kind, row.id, located.copyKey, suffix);
			const values = valuesFor(row.id, key, row);
			if (!values || Object.keys(values).length === 0) return;
			Object.assign(row, values);
			reg.written.set(key, { ...reg.written.get(key), ...values });
		});
	}, false));
};

const writeCopies = (
	api: StoreApi,
	reg: Registry,
	kind: EntityKind,
	id: string,
	valuesFor: (key: string, row: Row) => Values | undefined,
) => {
	for (const located of locate(api, kind)) {
		writeCopy(api, reg, kind, located, (rowId, key, row) => (rowId === id ? valuesFor(key, row) : undefined));
	}
};

/** Visits every current occurrence of an entity (state rows, not drafts). */
const forEachOccurrence = (api: StoreApi, kind: EntityKind, id: string, visit: (key: string, row: Row) => void) => {
	for (const located of locate(api, kind)) {
		located.copy.rows(located.data, (row, suffix) => {
			if (row?.id === id) visit(occurrenceKey(kind, id, located.copyKey, suffix), row);
		});
	}
};

/** Records a restore point for every field this group touches, the first time it meets the occurrence. */
const capturePreimage = (group: Group, key: string, row: Row) => {
	const preimage = group.preimages.get(key) ?? {};
	for (const field of group.touched) if (!(field in preimage)) preimage[field] = row[field];
	group.preimages.set(key, preimage);
};

/** Writes the display of every active group of this entity into every occurrence. */
const writeEntity = (api: StoreApi, reg: Registry, kind: EntityKind, id: string) => {
	for (const group of reg.groups.values()) {
		if (group.kind !== kind || group.id !== id) continue;
		forEachOccurrence(api, kind, id, (key, row) => capturePreimage(group, key, row));
		const values = display(group);
		writeCopies(api, reg, kind, id, () => values);
	}
};

const pruneGuards = (reg: Registry) => {
	const starts = [...reg.reads.values()];
	reg.guards = reg.guards.filter((guard) => starts.some((start) => start < guard.drainSeq));
};

const installGuard = (reg: Registry, guard: Guard) => {
	reg.guards.push(guard);
	pruneGuards(reg);
};

// ---------- 5. authoritative reconcile ----------

const reconcile = async (api: StoreApi, reg: Registry, group: Group, drainSeq: number) => {
	const epochAtRequest = reg.epochs.get(group.key);
	const result = await refetchAfterPending(api, DETAIL[group.kind], group.id);
	// Keep the folded or rolled-back state when the session reset or the read failed.
	if (sessionToken(api) !== group.token || !result?.isSuccess || !result.data) return;
	// A newer group began after the read was requested; its own settle or reconcile is authoritative.
	if (reg.epochs.get(group.key) !== epochAtRequest) return;
	const values = pick(group.touched, result.data);
	writeCopies(api, reg, group.kind, group.id, () => values);
	installGuard(reg, { kind: group.kind, id: group.id, values, drainSeq });
};

const drain = (api: StoreApi, reg: Registry, group: Group) => {
	const drainSeq = ++reg.seq;
	if (group.anySucceeded) {
		const values = pick(group.touched, group.confirmed);
		writeCopies(api, reg, group.kind, group.id, () => values);
		installGuard(reg, { kind: group.kind, id: group.id, values, drainSeq });
	} else {
		// Every intent failed: restore each occurrence to its own preimage, unless someone else changed it since
		// the helper last wrote there (compare-and-swap). Those are left to the reconcile.
		writeCopies(api, reg, group.kind, group.id, (key, row) => {
			const preimage = group.preimages.get(key);
			const written = reg.written.get(key);
			if (!preimage || !written || !sameFields(group.touched, row, written)) return undefined;
			return pick(group.touched, preimage);
		});
	}
	if (reg.groups.get(group.key) === group) reg.groups.delete(group.key);
	writeEntity(api, reg, group.kind, group.id);
	if (group.anyFailed) void reconcile(api, reg, group, drainSeq);
};

export interface OptimisticSpec {
	kind: EntityKind;
	id: string;
	intent: Intent;
	/** Votes only: the clicked copy, which seeds the group's confirmed counts when the group is created. */
	clicked?: Row;
}

export const voteIntent = (kind: EntityKind, clicked: Row, direction: "up" | "down"): OptimisticSpec =>
	({ kind, id: clicked.id, intent: { type: "vote", direction }, clicked });

export const editIntent = (kind: EntityKind, id: string, request: Row): OptimisticSpec =>
	({ kind, id, intent: { type: "edit", values: pick(EDIT_FIELDS[kind], request) } });

interface MutationLifecycle extends StoreApi {
	requestId: string;
	queryFulfilled: Promise<{ data: any }>;
}

/** The `onQueryStarted` of every optimistic vote and edit. */
export const runOptimistic = async (api: MutationLifecycle, spec: OptimisticSpec) => {
	const reg = registry(api);
	const { kind, id, intent } = spec;
	const key: GroupKey = `${kind}:${intent.type}:${id}`;
	let group = reg.groups.get(key);
	const created = !group;
	if (!group) {
		const epoch = (reg.epochs.get(key) ?? 0) + 1;
		reg.epochs.set(key, epoch);
		group = { key, kind, id, token: reg.token, epoch, touched: new Set(), confirmed: {}, intents: [],
			preimages: new Map(), anySucceeded: false, anyFailed: false };
		reg.groups.set(key, group);
	}
	const current = group;
	const fields = intent.type === "vote" ? [...VOTE_FIELDS] : Object.keys(intent.values);
	const added = fields.filter((field) => !current.touched.has(field));
	added.forEach((field) => current.touched.add(field));
	if (intent.type === "vote") {
		// A stale clicked argument only skews the pending display; the response or the reconcile corrects it.
		if (created) Object.assign(current.confirmed, pick(VOTE_FIELDS, spec.clicked));
	} else {
		// Edit arguments carry only changed values: seed the rest from the first cached copy, detail first.
		for (const field of added) {
			for (const located of locate(api, kind)) {
				let seed: unknown;
				located.copy.rows(located.data, (row) => {
					if (seed === undefined && row?.id === id) seed = row[field];
				});
				if (seed !== undefined) {
					current.confirmed[field] = seed;
					break;
				}
			}
		}
	}
	current.intents.push({ requestId: api.requestId, intent });
	writeEntity(api, reg, kind, id);

	try {
		const { data } = await api.queryFulfilled;
		if (sessionToken(api) !== current.token) return;
		Object.assign(current.confirmed, pick(current.touched, data));
		current.anySucceeded = true;
	} catch {
		// After a reset the group is abandoned: no writes and no reconcile.
		if (sessionToken(api) !== current.token) return;
		// Anything else, including a manual abort, is a failure whose outcome on the server is unknown.
		current.anyFailed = true;
	}
	current.intents = current.intents.filter((entry) => entry.requestId !== api.requestId);
	if (current.intents.length > 0) writeEntity(api, reg, kind, id);
	else drain(api, reg, current);
};

// ---------- 4. located reads ----------

interface ReadLifecycle extends StoreApi {
	requestId: string;
	queryFulfilled: Promise<{ data: any }>;
	getCacheEntry: () => { data?: any };
}

/**
 * The `onQueryStarted` of every located read. When the read lands it re-applies, in order:
 * 0. carried infinite pages (snapshots RTK appended to, not server data): helper-owned fields go back to the
 *    values the helper last wrote there;
 * 1. guards from groups that drained after this read started, as one list in installation order;
 * 2. active groups: network rows refresh their preimages, then the display is written.
 */
export const trackLocatedRead = (kind: EntityKind, endpoint: string) => async (arg: unknown, lifecycle: unknown) => {
	const api = lifecycle as ReadLifecycle;
	trackInflightRead(api, endpoint, arg);
	const reg = registry(api);
	const startSeq = ++reg.seq;
	reg.reads.set(api.requestId, startSeq);
	// RTK appends a fetched page to the cached pages it read at request start, which is this snapshot.
	const snapshot = api.getCacheEntry().data;
	const carried = new Set<unknown>(Array.isArray(snapshot?.pages) ? snapshot.pages : []);
	try {
		const { data } = await api.queryFulfilled;
		if (registries.get(api.dispatch) !== reg || sessionToken(api) !== reg.token) return;
		const copy = COPIES[kind].find((each) => each.endpoint === endpoint)!;
		const located = { copy, arg, copyKey: entryKey(endpoint, arg) };
		const carriedKeys = new Set<string>();
		copy.rows(data, (row, suffix, page) => {
			if (typeof row?.id !== "string") return;
			const key = occurrenceKey(kind, row.id, located.copyKey, suffix);
			if (page !== undefined && carried.has(page)) carriedKeys.add(key);
			else reg.written.delete(key); // a network row is server data: forget older helper writes
		});
		writeCopy(api, reg, kind, located, (_id, key) => (carriedKeys.has(key) ? reg.written.get(key) : undefined));
		for (const guard of reg.guards) {
			if (guard.kind !== kind || startSeq >= guard.drainSeq) continue;
			writeCopy(api, reg, kind, located, (rowId) => (rowId === guard.id ? guard.values : undefined));
		}
		const groups = [...reg.groups.values()].filter((group) => group.kind === kind);
		if (groups.length === 0) return;
		const current = endpoints[endpoint].select(arg)(api.getState()).data;
		for (const group of groups) {
			copy.rows(current, (row, suffix) => {
				if (row?.id !== group.id) return;
				const key = occurrenceKey(kind, group.id, located.copyKey, suffix);
				// The latest server read is the right restore point; a carried row never replaces one.
				if (carriedKeys.has(key)) capturePreimage(group, key, row);
				else group.preimages.set(key, pick(group.touched, row));
			});
			const values = display(group);
			writeCopy(api, reg, kind, located, (rowId) => (rowId === group.id ? values : undefined));
		}
	} catch {
		// A failed read changes nothing.
	} finally {
		reg.reads.delete(api.requestId);
		pruneGuards(reg);
	}
};

import type { ThunkAction, UnknownAction } from "@reduxjs/toolkit";
import type {
	BaseQueryApi,
	FetchArgs,
	FetchBaseQueryError,
	FetchBaseQueryMeta,
	QueryReturnValue,
} from "@reduxjs/toolkit/query";
import { apiSlice } from "./apiSlice";
import { sessionToken, type StoreApi } from "./session";
import { cacheEndpoint, entryKey, refetchAfterPending, trackInflightRead } from "./refetchAfterPending";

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
/** A cached row (entity) as the helpers see it. */
type Row = Record<string, unknown>;
/** Field values by field name. */
type Values = Map<string, unknown>;
type Dispatch = StoreApi["dispatch"];

const getOrCreate = <K extends object, V>(map: WeakMap<K, V>, key: K, create: () => V): V => {
	let value = map.get(key);
	if (value === undefined) {
		value = create();
		map.set(key, value);
	}
	return value;
};

const isRecord = (value: unknown): value is Row => typeof value === "object" && value !== null;
const arrayOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

// ---------- 1. per-key serialization ----------

type ApiResult<T> = QueryReturnValue<T, FetchBaseQueryError, FetchBaseQueryMeta | undefined>;
type BoundBaseQuery = (arg: string | FetchArgs) => ApiResult<unknown> | PromiseLike<ApiResult<unknown>>;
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
	(arg: A, api: BaseQueryApi, _extraOptions: unknown, baseQuery: BoundBaseQuery): Promise<ApiResult<T>> => {
		const byKey = getOrCreate(chains, api.dispatch, () => new Map<GroupKey, Promise<unknown>>());
		const key = keyOf(arg);
		const run = async (): Promise<ApiResult<T>> => {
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

type Visit = (row: Row, suffix: string, page?: Row) => void;
interface Copy {
	endpoint: string;
	/**
	 * Visits every row (and nested reply) of the cached data. `suffix` tells occurrences of one id in one copy
	 * apart: on infinite pages it is the page param plus the row's ordinal among rows with that id on the page,
	 * so removing another row never changes it.
	 */
	rows: (data: unknown, visit: Visit) => void;
	/** Removes every row with this id (infinite pages only). */
	remove?: (draft: unknown, id: string) => void;
}

/** Visits the record rows of a list. */
const eachRecord = (list: unknown, visit: (row: Row) => void) => {
	for (const row of arrayOf(list)) if (isRecord(row)) visit(row);
};

const pages = (
	rowsOf: (page: Row) => unknown,
	setRows: (page: Row, rows: unknown[]) => void,
): Pick<Copy, "rows" | "remove"> => ({
	rows: (data, visit) => {
		if (!isRecord(data)) return;
		const params = arrayOf(data.pageParams).values();
		arrayOf(data.pages).forEach((page, index) => {
			const param = params.next();
			if (!isRecord(page)) return;
			// The page param, not the index, keeps the key stable when a page is prepended.
			const suffix = JSON.stringify(param.done ? index : param.value ?? index);
			const ordinals = new Map<unknown, number>();
			eachRecord(rowsOf(page), (row) => {
				const ordinal = ordinals.get(row.id) ?? 0;
				ordinals.set(row.id, ordinal + 1);
				visit(row, `#${suffix}#${String(ordinal)}`, page);
			});
		});
	},
	remove: (draft, id) => {
		if (!isRecord(draft)) return;
		for (const page of arrayOf(draft.pages)) {
			if (!isRecord(page)) continue;
			const rows = arrayOf(rowsOf(page));
			const kept = rows.filter((row) => !isRecord(row) || row.id !== id);
			if (kept.length !== rows.length) setRows(page, kept);
		}
	},
});
const root = (withReplies: boolean) => (data: unknown, visit: Visit) => {
	if (!isRecord(data) || Array.isArray(data)) return;
	visit(data, "");
	if (withReplies) eachRecord(data.replies, (reply) => { visit(reply, ""); });
};
const list = (data: unknown, visit: Visit) => {
	eachRecord(data, (row) => {
		visit(row, "");
		eachRecord(row.replies, (reply) => { visit(reply, ""); });
	});
};
const entities = (data: unknown, visit: Visit) => {
	if (!isRecord(data) || !isRecord(data.entities)) return;
	for (const row of Object.values(data.entities)) if (isRecord(row)) visit(row, "");
};

interface KindSpec {
	/** Every cached copy that can show an entity's vote or edit fields. The detail endpoint comes first. */
	copies: readonly Copy[];
	/** Viewer-relative detail read used as the authoritative source after a failure. */
	detail: string;
	editFields: readonly string[];
}

const JOB_POSTING: KindSpec = {
	copies: [
		{ endpoint: "getJobPosting", rows: root(false) },
		{ endpoint: "getJobsCursor", ...pages((page) => page.jobPostings, (page, rows) => { page.jobPostings = rows; }) },
		{ endpoint: "searchJobPosts", rows: entities },
	],
	detail: "getJobPosting",
	editFields: ["title", "content", "budget", "area"],
};
const POST: KindSpec = {
	copies: [
		{ endpoint: "getPost", rows: root(false) },
		{ endpoint: "getPostsCursor", ...pages((page) => page.posts, (page, rows) => { page.posts = rows; }) },
		{ endpoint: "searchPosts", rows: entities },
	],
	detail: "getPost",
	editFields: ["title", "content"],
};
const COMMENT: KindSpec = {
	copies: [
		{ endpoint: "getComment", rows: root(true) },
		{ endpoint: "getCommentsByPostId", rows: list },
		{ endpoint: "getCommentsByJobPostingId", rows: list },
		{ endpoint: "getCommentsByUserId", rows: list },
	],
	detail: "getComment",
	editFields: ["content"],
};

const specOf = (kind: EntityKind): KindSpec => {
	switch (kind) {
		case "jobPosting":
			return JOB_POSTING;
		case "post":
			return POST;
		case "comment":
			return COMMENT;
	}
};

export const VOTE_FIELDS = ["upvotes", "downvotes", "isUpvoted", "isDownvoted"] as const;

/** The cache utilities the helpers use, addressed by endpoint name. */
interface CacheUtil {
	selectCachedArgsForQuery: (state: unknown, endpoint: string) => unknown[];
	updateQueryData: (
		endpoint: string,
		arg: unknown,
		recipe: (draft: unknown) => void,
		updateProvided?: boolean,
	) => ThunkAction<unknown, unknown, unknown, UnknownAction>;
}
const util = apiSlice.util as unknown as CacheUtil;

const occurrenceKey = (kind: EntityKind, id: string, copyKey: string, suffix: string) =>
	`${kind}:${id}@${copyKey}${suffix}`;

interface Located {
	copy: Copy;
	arg: unknown;
	copyKey: string;
	data: unknown;
}

/** Copies of this kind that currently hold data. */
const locate = (api: StoreApi, kind: EntityKind): Located[] => {
	const state = api.getState();
	const found: Located[] = [];
	for (const copy of specOf(kind).copies) {
		for (const arg of util.selectCachedArgsForQuery(state, copy.endpoint)) {
			const { data } = cacheEndpoint(copy.endpoint).select(arg)(state);
			if (data !== undefined) found.push({ copy, arg, data, copyKey: entryKey(copy.endpoint, arg) });
		}
	}
	return found;
};

/** The own fields of a row (or response), by name. */
const valuesOf = (row: object | undefined): Values => new Map(Object.entries(row ?? {}));

const pick = (fields: Iterable<string>, from: Values): Values => {
	const picked: Values = new Map();
	for (const field of fields) {
		const value = from.get(field);
		if (value !== undefined) picked.set(field, value);
	}
	return picked;
};
const sameFields = (fields: Iterable<string>, row: Row, values: Values) => {
	const current = valuesOf(row);
	return [...fields].every((field) => Object.is(current.get(field), values.get(field)));
};

// ---------- 2-3. registry, groups, intents ----------

export type Intent =
	| { type: "vote"; direction: "up" | "down" }
	| { type: "edit"; values: Values };

interface Group {
	key: GroupKey;
	kind: EntityKind;
	id: string;
	token: string;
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

/**
 * Values to re-assert on reads that started before `cutoff` (they may carry older data). The cutoff is the
 * drain for a mutation response, and the start of the authoritative GET for a reconcile.
 */
interface Guard {
	kind: EntityKind;
	id: string;
	values: Values;
	cutoff: number;
}

/** A successful delete, re-applied to reads that started before it (an in-flight append carries the row). */
interface Removal {
	kind: EntityKind;
	id: string;
	cutoff: number;
	/** Called once no read that started before the delete is still in flight. */
	settled: () => void;
}

/** The occurrence keys written into one cache entry, so they can be released with the entry. */
interface WrittenCopy {
	endpoint: string;
	arg: unknown;
	keys: Set<string>;
}

interface Registry {
	token: string;
	groups: Map<GroupKey, Group>;
	/** Per entity (`kind:id`), per field: bumped by every intent that touches the field. */
	epochs: Map<string, Map<string, number>>;
	/** Reconciles in flight, per entity. */
	reconciling: Map<string, number>;
	/** Every guard, in installation order; later guards win. */
	guards: Guard[];
	removals: Removal[];
	/** Start sequence of every tracked read in flight, by request id. */
	reads: Map<string, number>;
	seq: number;
	/** The fields the helper last wrote into each row occurrence (overlay, rollback, reconcile or guard). */
	written: Map<string, Values>;
	/** `written` keys by cache entry (`copyKey`). */
	writtenCopies: Map<string, WrittenCopy>;
}

const registries = new WeakMap<Dispatch, Registry>();

/** Releases the write records of cache entries RTK has removed. */
const releaseEvicted = (api: StoreApi, reg: Registry) => {
	if (reg.writtenCopies.size === 0) return;
	const state = api.getState();
	for (const [copyKey, copy] of reg.writtenCopies) {
		if (cacheEndpoint(copy.endpoint).select(copy.arg)(state).status !== "uninitialized") continue;
		for (const key of copy.keys) reg.written.delete(key);
		reg.writtenCopies.delete(copyKey);
	}
};

/** The registry of this store's current session; a reset starts a fresh one. */
const registry = (api: StoreApi): Registry => {
	const token = sessionToken(api);
	let reg = registries.get(api.dispatch);
	if (!reg || reg.token !== token) {
		reg = { token, groups: new Map(), epochs: new Map(), reconciling: new Map(), guards: [], removals: [],
			reads: new Map(), seq: 0, written: new Map(), writtenCopies: new Map() };
		registries.set(api.dispatch, reg);
	}
	releaseEvicted(api, reg);
	return reg;
};

const recordWrite = (reg: Registry, located: Pick<Located, "copy" | "arg" | "copyKey">, key: string, values: Values) => {
	reg.written.set(key, new Map([...(reg.written.get(key) ?? []), ...values]));
	let copy = reg.writtenCopies.get(located.copyKey);
	if (!copy) {
		copy = { endpoint: located.copy.endpoint, arg: located.arg, keys: new Set() };
		reg.writtenCopies.set(located.copyKey, copy);
	}
	copy.keys.add(key);
};

const forgetWrite = (reg: Registry, copyKey: string, key: string) => {
	reg.written.delete(key);
	const copy = reg.writtenCopies.get(copyKey);
	copy?.keys.delete(key);
	if (copy?.keys.size === 0) reg.writtenCopies.delete(copyKey);
};

const entityOf = (kind: EntityKind, id: string) => `${kind}:${id}`;

const bumpEpochs = (reg: Registry, kind: EntityKind, id: string, fields: Iterable<string>) => {
	const entity = entityOf(kind, id);
	let epochs = reg.epochs.get(entity);
	if (!epochs) {
		epochs = new Map();
		reg.epochs.set(entity, epochs);
	}
	for (const field of fields) epochs.set(field, (epochs.get(field) ?? 0) + 1);
};

/** Drops an entity's epochs once no active group or reconcile can compare against them. */
const retireEpochs = (reg: Registry, kind: EntityKind, id: string) => {
	const entity = entityOf(kind, id);
	if (reg.reconciling.has(entity)) return;
	for (const group of reg.groups.values()) if (group.kind === kind && group.id === id) return;
	reg.epochs.delete(entity);
};

const applyVote = (state: Values, direction: "up" | "down"): Values => {
	const [mine, mineFlag, other, otherFlag] = direction === "up"
		? ["upvotes", "isUpvoted", "downvotes", "isDownvoted"]
		: ["downvotes", "isDownvoted", "upvotes", "isUpvoted"];
	const count = (field: string) => Number(state.get(field) ?? 0);
	const next: Values = new Map(state);
	if (state.get(mineFlag)) {
		// toggle
		next.set(mine, count(mine) - 1).set(mineFlag, false);
	} else if (state.get(otherFlag)) {
		// change opposites
		next.set(other, count(other) - 1).set(otherFlag, false).set(mine, count(mine) + 1).set(mineFlag, true);
	} else {
		// new vote
		next.set(mine, count(mine) + 1).set(mineFlag, true);
	}
	return next;
};

const apply = (state: Values, intent: Intent): Values =>
	intent.type === "vote" ? applyVote(state, intent.direction) : new Map([...state, ...intent.values]);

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
	api.dispatch(util.updateQueryData(located.copy.endpoint, located.arg, (draft) => {
		located.copy.rows(draft, (row, suffix) => {
			if (typeof row.id !== "string") return;
			const key = occurrenceKey(kind, row.id, located.copyKey, suffix);
			const values = valuesFor(row.id, key, row);
			if (!values || values.size === 0) return;
			Object.assign(row, Object.fromEntries(values));
			recordWrite(reg, located, key, values);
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
			if (row.id === id) visit(occurrenceKey(kind, id, located.copyKey, suffix), row);
		});
	}
};

/** Records a restore point for every field this group touches, the first time it meets the occurrence. */
const capturePreimage = (group: Group, key: string, row: Row) => {
	const preimage: Values = group.preimages.get(key) ?? new Map<string, unknown>();
	const current = valuesOf(row);
	for (const field of group.touched) if (!preimage.has(field)) preimage.set(field, current.get(field));
	group.preimages.set(key, preimage);
};

/** Writes the display of every active group of this entity into every occurrence. */
const writeEntity = (api: StoreApi, reg: Registry, kind: EntityKind, id: string) => {
	for (const group of reg.groups.values()) {
		if (group.kind !== kind || group.id !== id) continue;
		forEachOccurrence(api, kind, id, (key, row) => { capturePreimage(group, key, row); });
		const values = display(group);
		writeCopies(api, reg, kind, id, () => values);
	}
};

/** Keeps guards and removals only while a read that started before them is still in flight. */
const pruneGuards = (reg: Registry) => {
	const starts = [...reg.reads.values()];
	const needed = ({ cutoff }: { cutoff: number }) => starts.some((start) => start < cutoff);
	reg.guards = reg.guards.filter(needed);
	const kept: Removal[] = [];
	for (const removal of reg.removals) {
		if (needed(removal)) kept.push(removal);
		else removal.settled();
	}
	reg.removals = kept;
};

const installGuard = (reg: Registry, guard: Guard) => {
	reg.guards.push(guard);
	pruneGuards(reg);
};

// ---------- 5. authoritative reconcile ----------

const reconcile = async (api: StoreApi, reg: Registry, group: Group, drainSeq: number) => {
	const entity = entityOf(group.kind, group.id);
	reg.reconciling.set(entity, (reg.reconciling.get(entity) ?? 0) + 1);
	const epochsAtRequest = new Map(reg.epochs.get(entity));
	let readStart: number | undefined;
	try {
		const result = await refetchAfterPending(api, specOf(group.kind).detail, group.id, {
			onSend: (requestId) => { readStart = reg.reads.get(requestId); },
		});
		// Keep the folded or rolled-back state when the session reset or the read failed.
		if (sessionToken(api) !== group.token || !result?.isSuccess || !isRecord(result.data)) return;
		// A newer intent on a field since the read was requested is authoritative for that field only.
		const epochs = reg.epochs.get(entity);
		const current = [...group.touched].filter((field) => epochs?.get(field) === epochsAtRequest.get(field));
		const values = pick(current, valuesOf(result.data));
		if (values.size === 0) return;
		writeCopies(api, reg, group.kind, group.id, () => values);
		// Reads that started before this authoritative GET may still carry older values.
		installGuard(reg, { kind: group.kind, id: group.id, values, cutoff: readStart ?? drainSeq });
	} finally {
		const left = (reg.reconciling.get(entity) ?? 1) - 1;
		if (left > 0) reg.reconciling.set(entity, left);
		else reg.reconciling.delete(entity);
		retireEpochs(reg, group.kind, group.id);
	}
};

const drain = (api: StoreApi, reg: Registry, group: Group) => {
	const drainSeq = ++reg.seq;
	if (group.anySucceeded) {
		const values = pick(group.touched, group.confirmed);
		writeCopies(api, reg, group.kind, group.id, () => values);
		installGuard(reg, { kind: group.kind, id: group.id, values, cutoff: drainSeq });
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
	retireEpochs(reg, group.kind, group.id);
};

export interface OptimisticSpec {
	kind: EntityKind;
	id: string;
	intent: Intent;
	/** Votes only: the clicked copy, which seeds the group's confirmed counts when the group is created. */
	clicked?: object;
}

export const voteIntent = (kind: EntityKind, clicked: { readonly id: string }, direction: "up" | "down"): OptimisticSpec =>
	({ kind, id: clicked.id, intent: { type: "vote", direction }, clicked });

export const editIntent = (kind: EntityKind, id: string, request: object): OptimisticSpec =>
	({ kind, id, intent: { type: "edit", values: pick(specOf(kind).editFields, valuesOf(request)) } });

interface MutationLifecycle extends StoreApi {
	requestId: string;
	queryFulfilled: Promise<{ data: unknown }>;
}

/** The `onQueryStarted` of every optimistic vote and edit. */
export const runOptimistic = async (api: MutationLifecycle, spec: OptimisticSpec) => {
	const reg = registry(api);
	const { kind, id, intent } = spec;
	const key: GroupKey = `${kind}:${intent.type}:${id}`;
	let group = reg.groups.get(key);
	const created = !group;
	if (!group) {
		group = { key, kind, id, token: reg.token, touched: new Set(), confirmed: new Map(), intents: [],
			preimages: new Map(), anySucceeded: false, anyFailed: false };
		reg.groups.set(key, group);
	}
	const current = group;
	const fields = intent.type === "vote" ? [...VOTE_FIELDS] : [...intent.values.keys()];
	bumpEpochs(reg, kind, id, fields);
	const added = fields.filter((field) => !current.touched.has(field));
	added.forEach((field) => current.touched.add(field));
	if (intent.type === "vote") {
		// A stale clicked argument only skews the pending display; the response or the reconcile corrects it.
		if (created) for (const [field, value] of pick(VOTE_FIELDS, valuesOf(spec.clicked))) current.confirmed.set(field, value);
	} else {
		// Edit arguments carry only changed values: seed the rest from the first cached copy, detail first.
		for (const field of added) {
			for (const located of locate(api, kind)) {
				let seed: unknown;
				located.copy.rows(located.data, (row) => {
					if (seed === undefined && row.id === id) seed = valuesOf(row).get(field);
				});
				if (seed !== undefined) {
					current.confirmed.set(field, seed);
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
		for (const [field, value] of pick(current.touched, valuesOf(isRecord(data) ? data : undefined)))
			current.confirmed.set(field, value);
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

/**
 * Records a successful delete. The caller still filters the cached copies at once; this re-applies the removal to
 * located reads already in flight (an infinite append carries the pages it read at request start).
 *
 * The returned promise resolves once every located read that started before the delete has landed and applied the
 * removal. Invalidate the deleted entity's tags only then: a landing append recomputes the feed's provided tags from
 * the carried pages, so an earlier invalidation would still match the feed and evict an unsubscribed one.
 */
export const recordRemoval = (api: StoreApi, kind: EntityKind, id: string): Promise<void> => {
	const reg = registry(api);
	let resolve!: () => void;
	const promise = new Promise<void>((settled) => { resolve = settled; });
	reg.removals.push({ kind, id, cutoff: ++reg.seq, settled: resolve });
	pruneGuards(reg);
	return promise;
};

/**
 * Test-only view of a store's registry. Pass the lifecycle `dispatch` (the one handed to `queryFn`), not
 * `store.dispatch`.
 */
export const inspectOptimisticRegistry = (api: Pick<StoreApi, "dispatch">) => {
	const reg = registries.get(api.dispatch);
	return {
		written: reg ? [...reg.written.keys()] : [],
		epochs: reg ? [...reg.epochs.keys()] : [],
	};
};

// ---------- 4. located reads ----------

interface ReadLifecycle extends StoreApi {
	requestId: string;
	queryFulfilled: Promise<{ data: unknown }>;
	getCacheEntry: () => { data?: unknown };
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
	const carried = new Set<unknown>(isRecord(snapshot) ? arrayOf(snapshot.pages) : []);
	try {
		const { data } = await api.queryFulfilled;
		if (registries.get(api.dispatch) !== reg || sessionToken(api) !== reg.token) return;
		const copy = specOf(kind).copies.find((each) => each.endpoint === endpoint);
		if (!copy) return;
		const located = { copy, arg, copyKey: entryKey(endpoint, arg) };
		const { remove } = copy;
		const removed = reg.removals.filter((removal) => removal.kind === kind && startSeq < removal.cutoff);
		if (remove && removed.length > 0) {
			api.dispatch(util.updateQueryData(endpoint, arg, (draft) => {
				for (const removal of removed) remove(draft, removal.id);
			}));
		}
		const carriedKeys = new Set<string>();
		copy.rows(data, (row, suffix, page) => {
			if (typeof row.id !== "string") return;
			const key = occurrenceKey(kind, row.id, located.copyKey, suffix);
			if (page !== undefined && carried.has(page)) carriedKeys.add(key);
			else forgetWrite(reg, located.copyKey, key); // a network row is server data: forget older helper writes
		});
		writeCopy(api, reg, kind, located, (_id, key) => (carriedKeys.has(key) ? reg.written.get(key) : undefined));
		for (const guard of reg.guards) {
			if (guard.kind !== kind || startSeq >= guard.cutoff) continue;
			writeCopy(api, reg, kind, located, (rowId) => (rowId === guard.id ? guard.values : undefined));
		}
		const groups = [...reg.groups.values()].filter((group) => group.kind === kind);
		if (groups.length === 0) return;
		const current = cacheEndpoint(endpoint).select(arg)(api.getState()).data;
		for (const group of groups) {
			copy.rows(current, (row, suffix) => {
				if (row.id !== group.id) return;
				const key = occurrenceKey(kind, group.id, located.copyKey, suffix);
				// The latest server read is the right restore point; a carried row never replaces one.
				if (carriedKeys.has(key)) capturePreimage(group, key, row);
				else group.preimages.set(key, pick(group.touched, valuesOf(row)));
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

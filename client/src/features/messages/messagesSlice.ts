import { apiSlice } from "../api/apiSlice";
import { MessageResponse, CreateMessageRequest } from "./types";
import config from "@/lib/util/config";
import * as signalR from "@microsoft/signalr";
import { createAction } from "@reduxjs/toolkit";
import { tokenManager } from "@/lib/services/TokenManager";
import {
	claimLifecycle,
	refetchAfterPending,
	releaseLifecycle,
	trackInflightRead,
} from "../api/refetchAfterPending";
import type { StoreApi } from "../api/session";

export const newMessageReceived = createAction<MessageResponse>(
	"messages/newMessageReceived"
);

/** How long to wait for MessagingReady after (re)connecting before catching up anyway (an older API). */
export const READY_FALLBACK_MS = 3000;

const DIGITS = "0123456789";

/** Whether `text` has exactly the shape of `pattern`, where "d" stands for one ASCII digit. */
const hasShape = (text: string, pattern: string) => {
	if (text.length !== pattern.length) return false;
	for (let index = 0; index < pattern.length; index += 1) {
		const expected = pattern.charAt(index);
		const actual = text.charAt(index);
		if (expected === "d" ? !DIGITS.includes(actual) : actual !== expected) return false;
	}
	return true;
};

/** "", "Z", or a "+hh:mm" / "-hh:mm" offset. */
const isZone = (zone: string) =>
	zone === "" || zone === "Z" || ((zone.startsWith("+") || zone.startsWith("-")) && hasShape(zone.slice(1), "dd:dd"));

/**
 * Splits `yyyy-MM-ddTHH:mm:ss[.f{1,7}][Z|±hh:mm]` into its parts in one linear pass, or returns undefined.
 */
const splitTimestamp = (text: string) => {
	const seconds = text.slice(0, 19);
	if (!hasShape(seconds, "dddd-dd-ddTdd:dd:dd")) return undefined;
	let fraction = "";
	let zone = text.slice(19);
	if (zone.startsWith(".")) {
		let end = 1;
		while (end < zone.length && DIGITS.includes(zone.charAt(end))) end += 1;
		fraction = zone.slice(1, end);
		if (fraction.length < 1 || fraction.length > 7) return undefined;
		zone = zone.slice(end);
	}
	return isZone(zone) ? { seconds, fraction, zone } : undefined;
};

/**
 * Microseconds since the epoch, exact below 2^53. History comes from PostgreSQL with microsecond precision,
 * while live frames and send responses carry .NET's 100 ns ticks; extra digits are truncated, as Npgsql does.
 * A timestamp without a zone is UTC. Unparseable strings are returned unchanged.
 */
export const epochMicros = (createdAt: string): number | string => {
	const parts = splitTimestamp(createdAt);
	if (!parts) return createdAt;
	const seconds = Date.parse(parts.seconds + (parts.zone === "" ? "Z" : parts.zone));
	if (Number.isNaN(seconds)) return createdAt;
	return seconds * 1000 + Number(parts.fraction.padEnd(6, "0").slice(0, 6));
};

const tuple = (message: MessageResponse) =>
	`${message.chatId}|${message.senderId}|${epochMicros(message.createdAt)}|${message.content}`;

/**
 * Identity rules shared by the cache merge and the live-arrival index:
 * - both have an id: they match when the ids are equal (distinct ids never collapse);
 * - only one has an id: they match on an exact tuple (chat, sender, microsecond time, content);
 * - neither has an id: they match on an exact tuple, so identical legacy tuples collapse into one row.
 * A match of an id-bearing message with a legacy entry upgrades the entry to that id.
 */
const findMatch = <E extends { id?: string }>(byId: Map<string, E>, byTuple: Map<string, E>, message: MessageResponse) => {
	if (message.id) {
		const sameId = byId.get(message.id);
		if (sameId) return sameId;
		const sameTuple = byTuple.get(tuple(message));
		return sameTuple && !sameTuple.id ? sameTuple : undefined;
	}
	return byTuple.get(tuple(message));
};

interface MessageIdentity {
	readonly id?: string;
	readonly tuple: string;
}

/**
 * Remembers the identity of live arrivals. It stores detached, frozen records, never the frame objects,
 * because frames are also handed to the cache, where Immer freezes what it receives.
 */
export class MessageIndex {
	private readonly byId = new Map<string, MessageIdentity>();
	private readonly byTuple = new Map<string, MessageIdentity>();

	find(message: MessageResponse) {
		return findMatch(this.byId, this.byTuple, message);
	}

	add(message: MessageResponse) {
		const record: MessageIdentity = Object.freeze({ id: message.id, tuple: tuple(message) });
		this.set(record);
		return record;
	}

	upgrade(record: MessageIdentity, id: string) {
		const next: MessageIdentity = Object.freeze({ ...record, id });
		this.set(next);
		return next;
	}

	private set(record: MessageIdentity) {
		if (record.id) this.byId.set(record.id, record);
		this.byTuple.set(record.tuple, record);
	}
}

const byTime = (a: MessageResponse, b: MessageResponse) => {
	const x = epochMicros(a.createdAt);
	const y = epochMicros(b.createdAt);
	if (typeof x === "number" && typeof y === "number" && x !== y) return x - y;
	if (typeof x !== typeof y) return typeof x === "number" ? -1 : 1;
	return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
};

/**
 * Merges messages into a cached list (an Immer draft): matching draft rows are upgraded in place, unmatched
 * messages are appended as shallow copies (caller-owned objects are never mutated or frozen), then the list
 * is sorted once.
 *
 * The merge keeps the union of rows. That is correct only while messages cannot be deleted (there is no delete
 * route); if deletion is ever added, the endpoint merge must become authoritative for server rows.
 */
export const mergeMessages = (draft: MessageResponse[], incoming: readonly MessageResponse[]) => {
	const byId = new Map<string, MessageResponse>();
	const byTuple = new Map<string, MessageResponse>();
	const index = (row: MessageResponse) => {
		if (row.id) byId.set(row.id, row);
		byTuple.set(tuple(row), row);
	};
	draft.forEach(index);
	let added = false;
	for (const message of incoming) {
		const match = findMatch(byId, byTuple, message);
		if (match) {
			if (message.id && !match.id) {
				match.id = message.id;
				byId.set(message.id, match);
			}
			continue;
		}
		const row = { ...message };
		draft.push(row);
		index(row);
		added = true;
	}
	if (added) draft.sort(byTime);
};

type Insert = (messages: MessageResponse[]) => void;
/** Per-store chat sinks, so a successful send goes through the same buffer as live frames. */
const sinks = new WeakMap<StoreApi["dispatch"], Map<string, Insert>>();
const sinksFor = (dispatch: StoreApi["dispatch"]) => {
	let chats = sinks.get(dispatch);
	if (!chats) {
		chats = new Map();
		sinks.set(dispatch, chats);
	}
	return chats;
};

export const messagingApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		getMessagesByChatId: builder.query<MessageResponse[], string>({
			query: (chatId) => `/messages?chatId=${chatId}`,
			merge: (current, incoming) => {
				mergeMessages(current, incoming);
			},
			onQueryStarted: (chatId, lifecycleApi) => {
				trackInflightRead(lifecycleApi, "getMessagesByChatId", chatId);
			},

			onCacheEntryAdded: async (chatId, lifecycleApi) => {
				const { dispatch, cacheDataLoaded, cacheEntryRemoved } = lifecycleApi;
				// Owns this entry until removal; a replacement entry under the same key gets its own token.
				const lifecycle = claimLifecycle(lifecycleApi, "getMessagesByChatId", chatId);
				const connection = new signalR.HubConnectionBuilder()
					.withUrl(`${config.VITE_SERVER_URL}/messagingHub`, {
						accessTokenFactory: async () =>
							(await tokenManager.getToken()) ?? "",
					})
					.withAutomaticReconnect()
					.build();

				let buffer: MessageResponse[] | null = [];
				// A property, not a local: cacheEntryRemoved sets it while start() is awaited.
				const entry = { removed: false };
				let ready = false;
				let fallback: ReturnType<typeof setTimeout> | undefined;
				const seenLive = new MessageIndex();

				// Re-reads history once the read in flight settles; stops if this lifecycle no longer owns the entry.
				const catchUp = () =>
					refetchAfterPending(lifecycleApi, "getMessagesByChatId", chatId, { lifecycle });

				// Buffers until history has loaded, so a fulfilled GET cannot replace live arrivals.
				const insert: Insert = (messages) => {
					if (entry.removed) return;
					if (buffer) {
						buffer.push(...messages);
						return;
					}
					lifecycleApi.updateCachedData((draft) => {
						mergeMessages(draft, messages);
					});
				};
				sinksFor(dispatch).set(chatId, insert);

				connection.on("ReceiveMessage", (message: MessageResponse & { receiverId?: string }) => {
					if (entry.removed || message.chatId !== chatId) return;
					const seen = seenLive.find(message);
					if (seen) {
						if (message.id && !seen.id) seenLive.upgrade(seen, message.id);
					} else {
						seenLive.add(message);
						dispatch(newMessageReceived(message));
					}
					insert([message]);
				});

				// Sent once the connection joined its profile group: history read from now on misses nothing.
				// Registered before start(), because it can be processed before start() resolves.
				connection.on("MessagingReady", () => {
					if (entry.removed) return;
					ready = true;
					clearTimeout(fallback);
					void catchUp();
				});
				connection.onreconnecting(() => {
					ready = false;
					clearTimeout(fallback);
				});
				// An older API never sends MessagingReady: catch up after a delay instead.
				const armFallback = () => {
					if (ready || entry.removed) return;
					clearTimeout(fallback);
					fallback = setTimeout(() => {
						if (!ready && !entry.removed) void catchUp();
					}, READY_FALLBACK_MS);
				};
				connection.onreconnected(armFallback);

				void cacheDataLoaded.then(() => {
					const buffered = buffer;
					buffer = null;
					if (buffered?.length) insert(buffered);
				}, () => {
					buffer = null;
				});
				// Hooked before start() so a removal while starting stops the connection at once.
				void cacheEntryRemoved.then(() => {
					entry.removed = true;
					buffer = null;
					clearTimeout(fallback);
					const chats = sinksFor(dispatch);
					if (chats.get(chatId) === insert) chats.delete(chatId);
					releaseLifecycle(lifecycleApi, "getMessagesByChatId", chatId, lifecycle);
					connection.stop().catch((error: unknown) => {
						console.error("Stopping the Messaging Hub failed:", error);
					});
				});

				try {
					await connection.start();
					if (entry.removed) await connection.stop();
					else armFallback();
				} catch (error) {
					console.error(
						"Connection to SignalR hub failed (messages):",
						error
					);
				}

				await cacheEntryRemoved;
			},
		}),

		sendMessage: builder.mutation<MessageResponse, CreateMessageRequest>({
			query: (message) => ({
				url: "/messages",
				method: "POST",
				body: message,
			}),
			onQueryStarted: async ({ chatId }, lifecycleApi) => {
				try {
					const { data } = await lifecycleApi.queryFulfilled;
					const sink = sinksFor(lifecycleApi.dispatch).get(chatId);
					if (sink) {
						sink([data]);
					} else {
						lifecycleApi.dispatch(messagingApiSlice.util.updateQueryData(
							"getMessagesByChatId", chatId, (draft) => {
								mergeMessages(draft, [data]);
							}
						));
					}
				} catch {
					// Failed sends do not alter the chat cache.
				}
			},
		}),
	}),
});

export const { useGetMessagesByChatIdQuery, useSendMessageMutation } =
	messagingApiSlice;

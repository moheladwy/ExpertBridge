import config from "@/lib/util/config";
import { apiSlice } from "../api/apiSlice";
import { NotificationResponse } from "./types";
import * as signalR from "@microsoft/signalr";
import { tokenManager } from "@/lib/services/TokenManager";

interface PendingReadState {
	requests: Set<string>;
	succeeded: boolean;
	shouldRollback: boolean;
}

const pendingReadsByUser = new Map<string, Map<string, PendingReadState>>();
const hubArrivalsByUser = new Map<string, Set<string>>();

const beginReadOperation = (userId: string, requestId: string, ids: string[], rollbackEligibleIds: string[] = ids) => {
	const userReads = pendingReadsByUser.get(userId) ?? new Map<string, PendingReadState>();
	ids.forEach((id) => {
		const read = userReads.get(id) ?? { requests: new Set<string>(), succeeded: false, shouldRollback: false };
		read.shouldRollback ||= rollbackEligibleIds.includes(id);
		read.requests.add(requestId);
		userReads.set(id, read);
	});
	pendingReadsByUser.set(userId, userReads);
};

const finishReadOperation = (userId: string, requestId: string, ids: string[], succeeded: boolean) => {
	const userReads = pendingReadsByUser.get(userId);
	const rollbackIds: string[] = [];
	ids.forEach((id) => {
		const read = userReads?.get(id);
		if (!read?.requests.has(requestId)) return;
		if (succeeded) read.succeeded = true;
		read.requests.delete(requestId);
		if (read.requests.size === 0) {
			if (!read.succeeded && read.shouldRollback) rollbackIds.push(id);
			userReads?.delete(id);
		}
	});
	if (userReads?.size === 0) pendingReadsByUser.delete(userId);
	return rollbackIds;
};

const notificationsApi = apiSlice.enhanceEndpoints({ addTagTypes: ["Notification"] });

export const notificationsApiSlice = notificationsApi.injectEndpoints({
	endpoints: (builder) => ({
		getNotifications: builder.query<NotificationResponse[], string>({
			query: () => "/notifications",
			providesTags: (_result, _error, userId) => [{ type: "Notification", id: userId }],
			onQueryStarted: async (userId, { queryFulfilled }) => {
				try {
					const { data } = await queryFulfilled;
					const pendingReads = pendingReadsByUser.get(userId);
					for (const item of data) {
						const pending = pendingReads?.get(item.id);
						if (item.isRead && pending) pending.succeeded = true;
					}
				} catch {
					// A failed fetch has no authoritative read status to reconcile.
				}
			},
			merge: (currentCache, serverNotifications, { arg: userId }) => {
				const currentById = new Map(currentCache.map((item) => [item.id, item]));
				const mergedServerNotifications = serverNotifications.map((item) => {
					const current = currentById.get(item.id);
					return current?.isRead ? { ...item, isRead: true } : item;
				});
				const serverIds = new Set(serverNotifications.map((item) => item.id));
				const hubArrivals = hubArrivalsByUser.get(userId);
				serverIds.forEach((id) => hubArrivals?.delete(id));
				const hubOnlyNotifications = currentCache.filter((item) =>
					!serverIds.has(item.id) && hubArrivals?.has(item.id)
				);
				return [...mergedServerNotifications, ...hubOnlyNotifications].sort(
					(a, b) => b.createdAt.localeCompare(a.createdAt)
				);
			},
			onCacheEntryAdded: async (currentUserId, lifecycleApi) => {
				const entryArrivals = new Set<string>();
				hubArrivalsByUser.set(currentUserId, entryArrivals);
				const connection = new signalR.HubConnectionBuilder()
					.withUrl(`${config.VITE_SERVER_URL}/notificationsHub`, {
						accessTokenFactory: async () =>
							(await tokenManager.getToken()) ?? "",
					})
					.withAutomaticReconnect()
					.build();

				const insertNotifications = (notifications: NotificationResponse[]) => {
					if (hubArrivalsByUser.get(currentUserId) !== entryArrivals) return;
					lifecycleApi.updateCachedData((draft) => {
						const existingIds = new Set(draft.map((item) => item.id));
						for (const item of notifications) {
							if (existingIds.has(item.id)) continue;
							entryArrivals.add(item.id);
							draft.push(item);
							existingIds.add(item.id);
						}
						draft.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
					});
				};
				let bufferedNotifications: NotificationResponse[] | null = [];
				connection.on("ReceiveNotification", (notification: NotificationResponse) => {
					if (notification.recipientId !== currentUserId) return;
					if (bufferedNotifications) {
						bufferedNotifications.push(notification);
					} else {
						insertNotifications([notification]);
					}
				});
				void lifecycleApi.cacheDataLoaded.then(() => {
					const buffered = bufferedNotifications;
					bufferedNotifications = null;
					if (buffered?.length) insertNotifications(buffered);
				}, () => { bufferedNotifications = null; });

				try {
					await connection.start();
				} catch (error) {
					console.error("Connection to Notifications Hub failed:", error);
				}

				await lifecycleApi.cacheEntryRemoved;
				entryArrivals.clear();
				if (hubArrivalsByUser.get(currentUserId) === entryArrivals) {
					hubArrivalsByUser.delete(currentUserId);
				}
				try {
					await connection.stop();
				} catch (error) {
					console.error("Stopping the Notifications Hub failed:", error);
				}
			},
		}),

		markNotificationRead: builder.mutation<null, { userId: string; notificationId: string }>({
			query: ({ notificationId }) => ({
				url: `/notifications/${notificationId}/read`,
				method: "PATCH",
			}),
			onQueryStarted: async ({ userId, notificationId }, lifecycleApi) => {
				const changedIds: string[] = [];
				lifecycleApi.dispatch(
					notificationsApiSlice.util.updateQueryData(
						"getNotifications",
						userId,
						(draft) => {
							const notification = draft.find((item) => item.id === notificationId);
							if (notification) {
								if (!notification.isRead) changedIds.push(notificationId);
								notification.isRead = true;
							}
						}
					)
				);
				beginReadOperation(userId, lifecycleApi.requestId, [notificationId], changedIds);

				try {
					await lifecycleApi.queryFulfilled;
					finishReadOperation(userId, lifecycleApi.requestId, [notificationId], true);
				} catch {
					const rollbackIds = finishReadOperation(userId, lifecycleApi.requestId, [notificationId], false);
					if (rollbackIds.length > 0) {
						lifecycleApi.dispatch(notificationsApiSlice.util.updateQueryData(
							"getNotifications", userId, (draft) => {
								draft.forEach((notification) => {
									if (rollbackIds.includes(notification.id)) notification.isRead = false;
								});
							}
						));
					}
				}
			},
		}),

		markAllNotificationsRead: builder.mutation<null, string>({
			query: () => ({ url: "/notifications", method: "PATCH" }),
			// The server may also mark notifications that arrived during the request.
			invalidatesTags: (_result, error, userId) => error ? [] : [{ type: "Notification", id: userId }],
			onQueryStarted: async (userId, lifecycleApi) => {
				let changedIds: string[] = [];
				let operationIds: string[] = [];
				lifecycleApi.dispatch(
					notificationsApiSlice.util.updateQueryData(
						"getNotifications",
						userId,
						(draft) => {
							operationIds = draft.map((notification) => notification.id);
							changedIds = draft.filter((notification) => !notification.isRead).map((notification) => notification.id);
							draft.forEach((notification) => { notification.isRead = true; });
						}
					)
				);
				beginReadOperation(userId, lifecycleApi.requestId, operationIds, changedIds);
				try {
					await lifecycleApi.queryFulfilled;
					finishReadOperation(userId, lifecycleApi.requestId, operationIds, true);
				} catch {
					const rollbackIds = finishReadOperation(userId, lifecycleApi.requestId, operationIds, false);
					if (rollbackIds.length > 0) {
						lifecycleApi.dispatch(notificationsApiSlice.util.updateQueryData(
							"getNotifications", userId, (draft) => {
								draft.forEach((notification) => {
									if (rollbackIds.includes(notification.id)) notification.isRead = false;
								});
							}
						));
					}
				}
			},
		}),
	}),
});

export const {
	useGetNotificationsQuery,
	useMarkNotificationReadMutation,
	useMarkAllNotificationsReadMutation,
} =
	notificationsApiSlice;

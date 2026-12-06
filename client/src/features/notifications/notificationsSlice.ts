import config from "@/lib/util/config";
import { apiSlice } from "../api/apiSlice";
import { NotificationResponse } from "./types";
import * as signalR from "@microsoft/signalr";
import { tokenManager } from "@/lib/services/TokenManager";

const pendingReadsByUser = new Map<string, Map<string, { requests: Set<string>; succeeded: boolean; shouldRollback: boolean }>>();

const beginReadOperation = (userId: string, requestId: string, ids: string[], rollbackEligibleIds: string[] = ids) => {
	const userReads = pendingReadsByUser.get(userId) ?? new Map();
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
		if (!read) return;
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

export const notificationsApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		getNotifications: builder.query<NotificationResponse[], string>({
			query: () => "/notifications",
			merge: (currentCache, serverNotifications) => {
				const currentById = new Map(currentCache.map((item) => [item.id, item]));
				const mergedServerNotifications = serverNotifications.map((item) => {
					const current = currentById.get(item.id);
					return current?.isRead ? { ...item, isRead: true } : item;
				});
				const serverIds = new Set(serverNotifications.map((item) => item.id));
				const hubOnlyNotifications = currentCache.filter((item) => !serverIds.has(item.id));
				return [...mergedServerNotifications, ...hubOnlyNotifications].sort(
					(a, b) => b.createdAt.localeCompare(a.createdAt)
				);
			},
			onCacheEntryAdded: async (currentUserId, lifecycleApi) => {
				const connection = new signalR.HubConnectionBuilder()
					.withUrl(`${config.VITE_SERVER_URL}/notificationsHub`, {
						accessTokenFactory: async () =>
							(await tokenManager.getToken()) ?? "",
					})
					.withAutomaticReconnect()
					.build();

				try {
					await connection.start();
					console.log("Connected to Notifications Hub.");

					connection.on(
						"ReceiveNotification",
						(notification: NotificationResponse) => {
							// console.log('notification received: ', notification);

							if (notification.recipientId !== currentUserId)
								return;

							lifecycleApi.updateCachedData((draft) => {
								if (!draft.some((item) => item.id === notification.id)) {
									draft.push(notification);
								}
								draft.sort((a, b) =>
									b.createdAt.localeCompare(a.createdAt)
								);
							});
						}
					);
				} catch (error) {
					console.error("Connection to Notifications Hub failed:", error);
				}

				await lifecycleApi.cacheEntryRemoved;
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

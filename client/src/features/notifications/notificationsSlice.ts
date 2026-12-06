import config from "@/lib/util/config";
import { apiSlice } from "../api/apiSlice";
import { NotificationResponse } from "./types";
import * as signalR from "@microsoft/signalr";
import { tokenManager } from "@/lib/services/TokenManager";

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
				const patchResult = lifecycleApi.dispatch(
					notificationsApiSlice.util.updateQueryData(
						"getNotifications",
						userId,
						(draft) => {
							const notification = draft.find((item) => item.id === notificationId);
							if (notification) notification.isRead = true;
						}
					)
				);

				try {
					await lifecycleApi.queryFulfilled;
				} catch {
					patchResult.undo();
				}
			},
		}),

		markAllNotificationsRead: builder.mutation<null, string>({
			query: () => ({ url: "/notifications", method: "PATCH" }),
			onQueryStarted: async (userId, lifecycleApi) => {
				const patchResult = lifecycleApi.dispatch(
					notificationsApiSlice.util.updateQueryData(
						"getNotifications",
						userId,
						(draft) => draft.forEach((notification) => { notification.isRead = true; })
					)
				);
				try {
					await lifecycleApi.queryFulfilled;
				} catch {
					patchResult.undo();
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

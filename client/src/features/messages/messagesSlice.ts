import { apiSlice } from "../api/apiSlice";
import { MessageResponse, CreateMessageRequest } from "./types";
import config from "@/lib/util/config";
import * as signalR from "@microsoft/signalr";
import { createAction } from "@reduxjs/toolkit";
import { tokenManager } from "@/lib/services/TokenManager";

export const newMessageReceived = createAction<MessageResponse>(
	"messages/newMessageReceived"
);

const messageKey = (message: MessageResponse) =>
	`${message.chatId}:${message.senderId}:${message.createdAt}:${message.content}`;

const appendMessage = (draft: MessageResponse[], message: MessageResponse) => {
	if (draft.some((item) => messageKey(item) === messageKey(message))) return;
	draft.push(message);
	draft.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
};

export const messagingApiSlice = apiSlice.injectEndpoints({
	endpoints: (builder) => ({
		getMessagesByChatId: builder.query<MessageResponse[], string>({
			query: (chatId) => `/messages?chatId=${chatId}`,

			onCacheEntryAdded: async (chatId, lifecycleApi) => {
				const connection = new signalR.HubConnectionBuilder()
					.withUrl(`${config.VITE_SERVER_URL}/messagingHub`, {
						accessTokenFactory: async () =>
							(await tokenManager.getToken()) ?? "",
					})
					.withAutomaticReconnect()
					.build();

				try {
					await connection.start();
					console.log(
						"Connected to Messaging Hub."
					);

					connection.on(
						"ReceiveMessage",
						(message: MessageResponse & { receiverId: string }) => {
							// Only cache if the message belongs to the chat
							if (message.chatId !== chatId) return;

							lifecycleApi.updateCachedData((draft) => {
								appendMessage(draft, message);
							});

							lifecycleApi.dispatch(newMessageReceived(message));
						}
					);
				} catch (error) {
					console.error(
						"Connection to SignalR hub failed (messages):",
						error
					);
				}

				await lifecycleApi.cacheEntryRemoved;
				try {
					await connection.stop();
				} catch (error) {
					console.error(
						"Connection to SignalR hub failed (messages):",
						error
					);
				}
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
					lifecycleApi.dispatch(messagingApiSlice.util.updateQueryData(
						"getMessagesByChatId", chatId, (draft) => {
							appendMessage(draft, data);
						}
					));
				} catch {
					// Failed sends do not alter the chat cache.
				}
			},
		}),
	}),
});

export const { useGetMessagesByChatIdQuery, useSendMessageMutation } =
	messagingApiSlice;

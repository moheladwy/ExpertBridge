import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { messagingApiSlice } from '../src/features/messages/messagesSlice.ts';
import { notificationsApiSlice } from '../src/features/notifications/notificationsSlice.ts';

for (const [label, endpoint, arg, path] of [
  ['chat', messagingApiSlice.endpoints.getMessagesByChatId, 'chat-1', '/messagingHub'],
  ['notifications', notificationsApiSlice.endpoints.getNotifications, 'profile-1', '/notificationsHub'],
]) {
  test(`${label} connects to its own authenticated realtime endpoint`, async () => {
    const store = configureStore({ reducer: { api: apiSlice.reducer },
      middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware) });
    const originalFetch = globalThis.fetch;
    const connections = [];
    globalThis.fetch = async () => Response.json([]);
    globalThis.__notificationHub = { onUrl: (url, options) => connections.push({ url, options }), setHandler() {} };
    try {
      await store.dispatch(endpoint.initiate(arg)).unwrap();
      assert.deepEqual(connections.map(({ url }) => url), [`https://synthetic.invalid/api${path}`]);
      assert.equal(typeof connections[0].options.accessTokenFactory, 'function');
    } finally {
      store.dispatch(apiSlice.util.resetApiState());
      globalThis.fetch = originalFetch;
      delete globalThis.__notificationHub;
    }
  });
}

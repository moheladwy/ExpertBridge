import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { messagingApiSlice } from '../src/features/messages/messagesSlice.ts';
import { notificationsApiSlice } from '../src/features/notifications/notificationsSlice.ts';
import { hubs, MESSAGING_HUB, NOTIFICATIONS_HUB } from './support/signalr-double.mjs';

let store;
const originalFetch = globalThis.fetch;
afterEach(() => {
  store?.dispatch(apiSlice.util.resetApiState());
  globalThis.fetch = originalFetch;
  hubs.reset();
});

function setup(fetchImpl) {
  store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware) });
  globalThis.fetch = fetchImpl;
  return store;
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const chatMessage = (content) => ({ senderId: 'profile-2', receiverId: 'profile-1', chatId: 'chat-1', content,
  isConfirmationMessage: false, createdAt: '2026-01-01T00:00:00.000Z' });
const notice = (id) => ({ id, createdAt: '2026-01-01T00:00:00.000Z', recipientId: 'profile-1',
  message: 'Ada sent you a message: hello', isRead: false });

for (const [label, endpoint, arg, url] of [
  ['chat', messagingApiSlice.endpoints.getMessagesByChatId, 'chat-1', MESSAGING_HUB],
  ['notifications', notificationsApiSlice.endpoints.getNotifications, 'profile-1', NOTIFICATIONS_HUB],
]) {
  test(`${label} connects to its own authenticated realtime endpoint`, async () => {
    setup(async () => Response.json([]));
    await store.dispatch(endpoint.initiate(arg)).unwrap();
    assert.deepEqual(hubs.all().map((connection) => connection.url), [url]);
    assert.equal(typeof hubs.latest(url).options.accessTokenFactory, 'function');
  });
}

test('chat and notifications subscribed together each handle only their own hub events', async () => {
  setup(async () => Response.json([]));
  const messages = () => messagingApiSlice.endpoints.getMessagesByChatId.select('chat-1')(store.getState()).data;
  const notifications = () => notificationsApiSlice.endpoints.getNotifications.select('profile-1')(store.getState()).data;
  await Promise.all([
    store.dispatch(messagingApiSlice.endpoints.getMessagesByChatId.initiate('chat-1')).unwrap(),
    store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1')).unwrap(),
  ]);
  await settle();

  assert.deepEqual(hubs.all().map((connection) => connection.url).sort(), [MESSAGING_HUB, NOTIFICATIONS_HUB]);
  // MessagingReady is a messaging-hub event too; handlers is a Map in registration order, hence the sort.
  assert.deepEqual([...hubs.latest(MESSAGING_HUB).handlers.keys()].sort(), ['MessagingReady', 'ReceiveMessage']);
  assert.deepEqual([...hubs.latest(NOTIFICATIONS_HUB).handlers.keys()], ['ReceiveNotification']);

  // A legacy chat frame on the notifications hub, or a notice on the messaging hub, reaches no listener.
  assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'ReceiveMessage', chatMessage('legacy')), 0);
  assert.equal(hubs.emit(MESSAGING_HUB, 'ReceiveNotification', notice('wrong-hub')), 0);
  assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'MessagingReady'), 0);
  assert.deepEqual(messages(), []);
  assert.deepEqual(notifications(), []);

  assert.equal(hubs.emit(MESSAGING_HUB, 'ReceiveMessage', chatMessage('hello')), 1);
  assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'ReceiveNotification', notice('preview')), 1);
  assert.deepEqual(messages().map(({ content }) => content), ['hello']);
  assert.deepEqual(notifications().map(({ id }) => id), ['preview']);
});

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { notificationsApiSlice } from '../src/features/notifications/notificationsSlice.ts';
import { NotificationCard } from '../src/views/components/common/notifications/NotificationCard.tsx';
import { hubs, NOTIFICATIONS_HUB } from './support/signalr-double.mjs';

let store;
afterEach(() => {
  store?.dispatch(apiSlice.util.resetApiState());
  hubs.reset();
});

/** Sends a server frame on the notifications hub URL; exactly the one open connection must handle it. */
function receiveNotification(payload) {
  assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'ReceiveNotification', payload), 1);
}

const notification = (id, isRead = false) => ({
  id,
  createdAt: `2026-01-0${id.slice(-1)}T00:00:00.000Z`,
  recipientId: 'profile-1',
  message: `Notification ${id}`,
  isRead,
});

function setup(fetchImpl) {
  store = configureStore({
    reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().concat(apiSlice.middleware),
  });
  globalThis.fetch = fetchImpl;
  return store;
}

test('resetting the cache on sign-out stops the notification connection', async () => {
  setup(async () => Response.json([notification('notification-1')]));
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));
  store.dispatch(apiSlice.util.resetApiState());
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(hubs.all().map(({ url, stops }) => [url, stops]), [[NOTIFICATIONS_HUB, 1]]);
});

function getNotifications() {
  return notificationsApiSlice.endpoints.getNotifications.select('profile-1')(store.getState()).data;
}

const moderationNotice = {
  id: 'moderation-0123456789abcdef0123456789abcdef',
  createdAt: '2026-01-02T00:00:00.000Z',
  recipientId: 'profile-1',
  message: 'Moderation restored one of your comments.',
  isRead: false,
  actionUrl: null,
  iconUrl: null,
  iconActionUrl: null,
};

test('a moderation notice without links or icons still renders and can be marked as read', () => {
  setup(() => assert.fail('Rendering must not send requests'));
  const tree = createElement(Provider, { store }, createElement(MemoryRouter, null,
    createElement(NotificationCard, { notification: moderationNotice, userId: 'profile-1', isNewNotification: true })));
  const markup = renderToStaticMarkup(tree);
  assert.match(markup, /Moderation restored one of your comments\./);
  assert.match(markup, /aria-label="Mark notification as read"/);
  assert.doesNotMatch(markup, /<a\b|<img\b|View Details/);
});

test('a retried moderation notice deduplicates with polling and does not undo a confirmed read', async () => {
  let results = [];
  setup(async () => Response.json(results));
  const query = store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));
  await query.unwrap();
  receiveNotification(moderationNotice);
  receiveNotification({ ...moderationNotice });
  assert.deepEqual(getNotifications(), [moderationNotice]);

  results = [{ ...moderationNotice, isRead: true }];
  await query.refetch().unwrap();
  receiveNotification({ ...moderationNotice });
  assert.deepEqual(getNotifications(), results);
});

test('a live notification during the initial HTTP request is not lost', async () => {
  let finishList;
  setup(() => new Promise((resolve) => { finishList = resolve; }));
  const query = store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));
  await new Promise((resolve) => setImmediate(resolve));

  receiveNotification(notification('notification-2'));
  receiveNotification(notification('notification-1'));
  finishList(Response.json([notification('notification-1', true)]));
  await query.unwrap();

  assert.deepEqual(getNotifications().map(({ id, isRead }) => [id, isRead]), [
    ['notification-2', false], ['notification-1', true],
  ]);
});

test('a failed local read cannot revert a server-confirmed read received during the request', async () => {
  let failRead;
  let serverHasRead = false;
  setup(async (request) => {
    if (request.method === 'PATCH') {
      return new Promise((resolve) => { failRead = () => resolve(Response.json({}, { status: 500 })); });
    }
    return Response.json([notification('notification-1', serverHasRead)]);
  });

  const query = store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));
  await query.unwrap();
  const read = store.dispatch(notificationsApiSlice.endpoints.markNotificationRead.initiate({
    userId: 'profile-1', notificationId: 'notification-1',
  }));
  serverHasRead = true;
  await query.refetch().unwrap();
  failRead();
  await assert.rejects(read.unwrap());

  assert.equal(getNotifications()[0].isRead, true);
});

test('fetching notifications leaves unread items unread without a read request', async () => {
  const methods = [];
  setup(async (request) => {
    methods.push(request.method);
    return Response.json([notification('notification-1')]);
  });

  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  assert.deepEqual(methods, ['GET']);
  assert.equal(getNotifications()[0].isRead, false);
});

test('per-item mark-read is optimistic and persists the item id', async () => {
  setup(async (request) => request.method === 'PATCH'
    ? Response.json(null)
    : Response.json([notification('notification-1')]));
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  await store.dispatch(notificationsApiSlice.endpoints.markNotificationRead.initiate({
    userId: 'profile-1', notificationId: 'notification-1',
  })).unwrap();

  assert.equal(getNotifications()[0].isRead, true);
});

test('per-item mark-read rolls back when the request fails', async () => {
  setup(async (request) => request.method === 'PATCH'
    ? Response.json({}, { status: 500 })
    : Response.json([notification('notification-1')]));
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  await assert.rejects(store.dispatch(notificationsApiSlice.endpoints.markNotificationRead.initiate({
    userId: 'profile-1', notificationId: 'notification-1',
  })).unwrap());

  assert.equal(getNotifications()[0].isRead, false);
});

test('bulk mark-read is optimistic, persists, and includes every unread item', async () => {
  let patchedUrl;
  setup(async (request) => {
    if (request.method === 'PATCH') { patchedUrl = request.url; return Response.json(null); }
    return Response.json([notification('notification-1'), notification('notification-2', true)]);
  });
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  await store.dispatch(notificationsApiSlice.endpoints.markAllNotificationsRead.initiate('profile-1')).unwrap();

  assert.equal(patchedUrl, 'https://synthetic.invalid/api/notifications');
  assert.deepEqual(getNotifications().map((item) => item.isRead), [true, true]);
});

test('a successful bulk read reconciles notifications that arrived during the request', async () => {
  let finishBulk;
  let nextList;
  setup(async (request) => {
    if (request.method === 'PATCH') {
      return new Promise((resolve) => { finishBulk = () => resolve(new Response(null, { status: 204 })); });
    }
    return Response.json(nextList ?? [notification('notification-1')]);
  });
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  const bulk = store.dispatch(notificationsApiSlice.endpoints.markAllNotificationsRead.initiate('profile-1'));
  await new Promise((resolve) => setImmediate(resolve));
  receiveNotification(notification('notification-2'));
  nextList = [notification('notification-1', true), notification('notification-2', true), notification('notification-3')];
  finishBulk();
  await bulk.unwrap();
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));

  assert.deepEqual(getNotifications().map(({ id, isRead }) => [id, isRead]), [
    ['notification-3', false], ['notification-2', true], ['notification-1', true],
  ]);
});

test('bulk mark-read rolls back when the request fails', async () => {
  setup(async (request) => request.method === 'PATCH'
    ? Response.json({}, { status: 500 })
    : Response.json([notification('notification-1')]));
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  await assert.rejects(store.dispatch(notificationsApiSlice.endpoints.markAllNotificationsRead.initiate('profile-1')).unwrap());

  assert.equal(getNotifications()[0].isRead, false);
});

test('a failed bulk read preserves a successful item read and notifications reordered while it was pending', async () => {
  let failBulk;
  setup(async (request) => {
    if (request.method === 'PATCH' && request.url.endsWith('/notifications')) {
      return new Promise((resolve) => { failBulk = () => resolve(Response.json({}, { status: 500 })); });
    }
    if (request.method === 'PATCH') return Response.json(null);
    return Response.json([notification('notification-1'), notification('notification-2')]);
  });
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  const bulkRequest = store.dispatch(notificationsApiSlice.endpoints.markAllNotificationsRead.initiate('profile-1'));
  await store.dispatch(notificationsApiSlice.endpoints.markNotificationRead.initiate({
    userId: 'profile-1', notificationId: 'notification-1',
  })).unwrap();
  receiveNotification(notification('notification-3'));
  failBulk();
  await assert.rejects(bulkRequest.unwrap());

  assert.deepEqual(getNotifications().map((item) => item.id), [
    'notification-3', 'notification-2', 'notification-1',
  ]);
  assert.deepEqual(getNotifications().map((item) => item.isRead), [false, false, true]);
});

test('a failed item read cannot undo a successful overlapping bulk read', async () => {
  let failItem;
  setup(async (request) => {
    if (request.method === 'PATCH' && request.url.endsWith('/notifications')) return Response.json(null);
    if (request.method === 'PATCH') {
      return new Promise((resolve) => { failItem = () => resolve(Response.json({}, { status: 500 })); });
    }
    return Response.json([notification('notification-1'), notification('notification-2')]);
  });
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  const itemRequest = store.dispatch(notificationsApiSlice.endpoints.markNotificationRead.initiate({
    userId: 'profile-1', notificationId: 'notification-1',
  }));
  await store.dispatch(notificationsApiSlice.endpoints.markAllNotificationsRead.initiate('profile-1')).unwrap();
  failItem();
  await assert.rejects(itemRequest.unwrap());

  assert.deepEqual(getNotifications().map((item) => item.isRead), [true, true]);
});

test('overlapping item and bulk failures restore originally unread IDs', async () => {
  let failItem;
  let failBulk;
  setup(async (request) => {
    if (request.method === 'PATCH' && request.url.endsWith('/notifications')) {
      return new Promise((resolve) => { failBulk = () => resolve(Response.json({}, { status: 500 })); });
    }
    if (request.method === 'PATCH') {
      return new Promise((resolve) => { failItem = () => resolve(Response.json({}, { status: 500 })); });
    }
    return Response.json([notification('notification-1')]);
  });
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));

  const itemRequest = store.dispatch(notificationsApiSlice.endpoints.markNotificationRead.initiate({
    userId: 'profile-1', notificationId: 'notification-1',
  }));
  const bulkRequest = store.dispatch(notificationsApiSlice.endpoints.markAllNotificationsRead.initiate('profile-1'));
  await new Promise((resolve) => setImmediate(resolve));
  failItem();
  await assert.rejects(itemRequest.unwrap());
  failBulk();
  await assert.rejects(bulkRequest.unwrap());

  assert.equal(getNotifications()[0].isRead, false);
});

test('a newly received notification remains unread and survives a stale refetch', async () => {
  setup(async () => Response.json([notification('notification-1', true)]));
  const query = store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));
  await query;

  receiveNotification(notification('notification-2'));
  assert.deepEqual(getNotifications().map((item) => item.isRead), [false, true]);

  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1', { forceRefetch: true }));
  assert.deepEqual(getNotifications().map((item) => item.id), ['notification-2', 'notification-1']);
  assert.deepEqual(getNotifications().map((item) => item.isRead), [false, true]);
  query.unsubscribe();
});

test('a stale refetch cannot undo a successful optimistic read state', async () => {
  let listRequests = 0;
  setup(async (request) => {
    if (request.method === 'PATCH') return Response.json(null);
    listRequests += 1;
    return Response.json([notification('notification-1', false)]);
  });
  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1'));
  await store.dispatch(notificationsApiSlice.endpoints.markNotificationRead.initiate({
    userId: 'profile-1', notificationId: 'notification-1',
  })).unwrap();

  await store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('profile-1', { forceRefetch: true }));

  assert.equal(listRequests, 2);
  assert.equal(getNotifications()[0].isRead, true);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { notificationsApiSlice } from '../src/features/notifications/notificationsSlice.ts';

test('returning to the tab updates read state changed elsewhere without marking notifications read', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = Object.assign(new EventTarget(), { document: { visibilityState: 'visible' } });
  const { store } = await import('../src/app/store.ts');
  let isRead = false;
  let reads = 0;
  let writes = 0;
  globalThis.fetch = async (request) => {
    if (request.method !== 'GET') writes += 1;
    reads += 1;
    return Response.json([{ id: 'tab-notice', recipientId: 'tab-viewer', message: 'A new notification',
      createdAt: '2026-01-01T00:00:00.000Z', isRead }]);
  };
  try {
    const endpoint = notificationsApiSlice.endpoints.getNotifications;
    const pending = store.dispatch(endpoint.initiate('tab-viewer', { subscriptionOptions: { refetchOnFocus: true } }));
    await pending.unwrap();
    assert.equal(endpoint.select('tab-viewer')(store.getState()).data[0].isRead, false);
    isRead = true;
    globalThis.window.dispatchEvent(new Event('visibilitychange'));
    await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
    assert.equal(endpoint.select('tab-viewer')(store.getState()).data[0].isRead, true);
    assert.equal(reads, 2);
    assert.equal(writes, 0);
  } finally {
    store.dispatch(apiSlice.util.resetApiState());
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});

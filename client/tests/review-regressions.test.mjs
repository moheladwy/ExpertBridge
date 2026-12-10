import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { jobOffersApiSlice } from '../src/features/jobs/jobOffersSlice.ts';
import { messagingApiSlice } from '../src/features/messages/messagesSlice.ts';
import { notificationsApiSlice } from '../src/features/notifications/notificationsSlice.ts';
import { hubs, MESSAGING_HUB, NOTIFICATIONS_HUB } from './support/signalr-double.mjs';

let store;
afterEach(() => {
  store?.dispatch(apiSlice.util.resetApiState());
  hubs.reset();
});

function setup(fetchImpl) {
  store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware) });
  globalThis.fetch = fetchImpl;
  return store;
}

const author = { id: 'author-1', firstName: 'Ada', lastName: 'Lovelace' };
const offer = (id) => ({ id, title: id, description: 'description', budget: 10, area: 'Remote',
  createdAt: '2026-01-01T00:00:00.000Z', author });
const notification = (id) => ({ id, createdAt: '2026-01-01T00:00:00.000Z', recipientId: 'user-1',
  message: id, isRead: false });
const message = (content) => ({ senderId: 'user-1', chatId: 'chat-1', content,
  isConfirmationMessage: false, createdAt: '2026-01-01T00:00:00.000Z' });

test('a late failed acceptance never restores an offer whose concurrent acceptance succeeded', async () => {
  const pending = [];
  const pendingLists = [];
  let listRequests = 0;
  setup(async (request) => {
    if (request.method === 'PATCH') return new Promise((resolve) => pending.push(resolve));
    if (++listRequests <= 2) return Response.json([offer('offer-1'), offer('offer-2')]);
    return new Promise((resolve) => pendingLists.push(resolve));
  });
  await Promise.all([
    store.dispatch(jobOffersApiSlice.endpoints.getMyJobOffers.initiate()),
    store.dispatch(jobOffersApiSlice.endpoints.getReceivedJobOffers.initiate()),
  ]);
  const first = store.dispatch(jobOffersApiSlice.endpoints.acceptOffer.initiate('offer-1'));
  const second = store.dispatch(jobOffersApiSlice.endpoints.acceptOffer.initiate('offer-2'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pending.length, 2);
  pending[1](Response.json({ id: 'created-job' }));
  await second.unwrap();
  pending[0](Response.json({}, { status: 500 }));
  await assert.rejects(first.unwrap());
  await new Promise((resolve) => setImmediate(resolve));
  const getIds = (endpoint) => endpoint.select()(store.getState()).data.map(({ id }) => id);
  const lists = [jobOffersApiSlice.endpoints.getMyJobOffers, jobOffersApiSlice.endpoints.getReceivedJobOffers];
  const idsBeforeRefresh = lists.map(getIds);
  const queries = store.dispatch(apiSlice.util.getRunningQueriesThunk());
  for (const resolve of pendingLists) resolve(Response.json([offer('offer-1')]));
  await Promise.all(queries);
  assert(idsBeforeRefresh.every((ids) => !ids.includes('offer-2')));
  assert.deepEqual(lists.map(getIds), [['offer-1'], ['offer-1']]);
});

test('a failed acceptance with failed reconciliation restores only its offer', async () => {
  let listReads = 0;
  let finishMutation;
  setup(async (request) => {
    if (request.method === 'GET') {
      if (++listReads <= 2) return Response.json([offer('failed'), offer('unrelated')]);
      return Response.json([], { status: 500 });
    }
    return new Promise((resolve) => { finishMutation = resolve; });
  });
  const mine = jobOffersApiSlice.endpoints.getMyJobOffers;
  const received = jobOffersApiSlice.endpoints.getReceivedJobOffers;
  await Promise.all([store.dispatch(mine.initiate()), store.dispatch(received.initiate())]);
  const mutation = store.dispatch(jobOffersApiSlice.endpoints.acceptOffer.initiate('failed'));
  await new Promise((resolve) => setImmediate(resolve));
  finishMutation(Response.json({}, { status: 500 }));
  await assert.rejects(mutation.unwrap());
  await new Promise((resolve) => setImmediate(resolve));
  const running = store.dispatch(apiSlice.util.getRunningQueriesThunk());
  await Promise.all(running);
  assert.deepEqual([mine, received].map((endpoint) => endpoint.select()(store.getState()).data.map(({ id }) => id)),
    [['failed', 'unrelated'], ['failed', 'unrelated']]);
});

test('a failed overlapping acceptance does not restore an offer accepted by its peer', async () => {
  let listReads = 0;
  const finishMutations = [];
  setup(async (request) => {
    if (request.method === 'GET') {
      if (++listReads <= 2) return Response.json([offer('same'), offer('unrelated')]);
      return Response.json([], { status: 500 });
    }
    return new Promise((resolve) => finishMutations.push(resolve));
  });
  const mine = jobOffersApiSlice.endpoints.getMyJobOffers;
  const received = jobOffersApiSlice.endpoints.getReceivedJobOffers;
  await Promise.all([store.dispatch(mine.initiate()), store.dispatch(received.initiate())]);
  const failed = store.dispatch(jobOffersApiSlice.endpoints.acceptOffer.initiate('same'));
  const succeeded = store.dispatch(jobOffersApiSlice.endpoints.acceptOffer.initiate('same'));
  await new Promise((resolve) => setImmediate(resolve));
  finishMutations[1](Response.json({ id: 'created' }));
  await succeeded.unwrap();
  finishMutations[0](Response.json({}, { status: 500 }));
  await assert.rejects(failed.unwrap());
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
  assert.deepEqual([mine, received].map((endpoint) => endpoint.select()(store.getState()).data.map(({ id }) => id)),
    [['unrelated'], ['unrelated']]);
});

test('a later successful reconciliation prevents a queued restore only for that list', async () => {
  const mutations = [];
  const readsByUrl = new Map();
  setup(async (request) => {
    if (request.method === 'PATCH') return new Promise((resolve) => mutations.push(resolve));
    const reads = (readsByUrl.get(request.url) ?? 0) + 1;
    readsByUrl.set(request.url, reads);
    if (reads === 1) return Response.json([offer('withdrawn'), offer('unrelated')]);
    if (reads >= 3 && request.url.endsWith('/received')) return Response.json([offer('unrelated')]);
    return Response.json([], { status: 500 });
  });
  const { getMyJobOffers: mine, getReceivedJobOffers: received, acceptOffer } = jobOffersApiSlice.endpoints;
  await Promise.all([store.dispatch(mine.initiate()), store.dispatch(received.initiate())]);
  const first = store.dispatch(acceptOffer.initiate('withdrawn'));
  const second = store.dispatch(acceptOffer.initiate('withdrawn'));
  await new Promise((resolve) => setImmediate(resolve));
  mutations[0](Response.json({}, { status: 500 }));
  await assert.rejects(first.unwrap());
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...readsByUrl.values()], [2, 2]);
  mutations[1](Response.json({}, { status: 500 }));
  await assert.rejects(second.unwrap());
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
  await new Promise((resolve) => setImmediate(resolve));
  const ids = (endpoint) => endpoint.select()(store.getState()).data.map(({ id }) => id);
  assert.deepEqual(ids(received), ['unrelated']);
  assert.deepEqual(ids(mine), ['withdrawn', 'unrelated']);
});

test('status and delete refetch the subscribed sent/received offer lists', async () => {
  const reads = { sent: 0, received: 0 };
  setup(async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && path.endsWith('/jobs/offers/received')) {
      reads.received += 1;
      return Response.json([offer('offer-1'), offer('offer-2')]);
    }
    if (request.method === 'GET' && path.endsWith('/jobs/offers')) {
      reads.sent += 1;
      return Response.json([offer('offer-1'), offer('offer-2')]);
    }
    if (path.endsWith('/status')) return Response.json({ ...offer('offer-1'), status: 'declined' });
    if (request.method === 'DELETE') return Response.json(null);
    return Response.json([]);
  });
  const { getMyJobOffers: sent, getReceivedJobOffers: received } = jobOffersApiSlice.endpoints;
  await Promise.all([store.dispatch(sent.initiate()), store.dispatch(received.initiate())]);
  // offer-2 is still in both lists, so its per-ID tag must select both list entries.
  const invalidated = apiSlice.util.selectInvalidatedBy(store.getState(), [{ type: 'JobOffer', id: 'offer-2' }])
    .map(({ queryCacheKey }) => queryCacheKey).sort();
  assert.deepEqual(invalidated, ['getMyJobOffers(undefined)', 'getReceivedJobOffers(undefined)']);

  const receivedBefore = reads.received;
  await store.dispatch(jobOffersApiSlice.endpoints.updateJobOfferStatus.initiate({ id: 'offer-1', status: 'declined' })).unwrap();
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reads.received, receivedBefore + 1);

  const sentBefore = reads.sent;
  await store.dispatch(jobOffersApiSlice.endpoints.deleteJobOffer.initiate('offer-1')).unwrap();
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(reads.sent, sentBefore + 1);
});

test('successful send populates sender cache and duplicate hub delivery is deduplicated', async () => {
  setup(async (request) => request.method === 'POST'
    ? Response.json(message('hello')) : Response.json([]));
  await Promise.all([
    store.dispatch(messagingApiSlice.endpoints.getMessagesByChatId.initiate('chat-1')),
    store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('user-1')),
  ]);
  await store.dispatch(messagingApiSlice.endpoints.sendMessage.initiate({ chatId: 'chat-1', content: 'hello' })).unwrap();
  const messages = () => messagingApiSlice.endpoints.getMessagesByChatId.select('chat-1')(store.getState()).data;
  // The HTTP response alone fills the sender's cache, before any hub event is delivered.
  assert.deepEqual(messages().map(({ content }) => content), ['hello']);
  assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'ReceiveMessage', message('legacy bridge copy')), 0);
  assert.deepEqual(messages().map(({ content }) => content), ['hello']);
  assert.equal(hubs.emit(MESSAGING_HUB, 'ReceiveMessage', message('hello')), 1);
  assert.deepEqual(messages().map(({ content }) => content), ['hello']);
});

test('authoritative notification response removes deleted server entries and retains hub arrivals', async () => {
  let resolveList;
  setup(() => new Promise((resolve) => { resolveList = resolve; }));
  const query = store.dispatch(notificationsApiSlice.endpoints.getNotifications.initiate('user-1'));
  await new Promise((resolve) => setImmediate(resolve));
  resolveList(Response.json([notification('old') ]));
  await query.unwrap();
  const refresh = query.refetch();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'ReceiveNotification', notification('live')), 1);
  resolveList(Response.json([]));
  await refresh.unwrap();
  assert.deepEqual(notificationsApiSlice.endpoints.getNotifications.select('user-1')(store.getState()).data.map(({ id }) => id), ['live']);
});

test('a duplicate hub event does not keep a deleted server notification alive', async () => {
  let current = [notification('old')];
  setup(async () => Response.json(current));
  const endpoint = notificationsApiSlice.endpoints.getNotifications;
  const query = store.dispatch(endpoint.initiate('user-1'));
  await query.unwrap();
  assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'ReceiveNotification', notification('old')), 1);
  current = [];
  await query.refetch().unwrap();
  assert.deepEqual(endpoint.select('user-1')(store.getState()).data, []);
});

test('stale notification entry cleanup preserves replacement hub arrivals', async () => {
  const starts = [];
  hubs.configure(NOTIFICATIONS_HUB, { onStart: () => new Promise((resolve) => starts.push(resolve)) });
  setup(async () => Response.json([]));
  const endpoint = notificationsApiSlice.endpoints.getNotifications;
  const first = store.dispatch(endpoint.initiate('user-1'));
  await first.unwrap();
  await new Promise((resolve) => setImmediate(resolve));
  store.dispatch(apiSlice.util.resetApiState());
  const replacement = store.dispatch(endpoint.initiate('user-1'));
  await replacement.unwrap();
  await new Promise((resolve) => setImmediate(resolve));
  const [stale, current] = hubs.to(NOTIFICATIONS_HUB);
  assert.equal(current.emit('ReceiveNotification', notification('replacement-arrival')), 1);
  assert.equal(stale.emit('ReceiveNotification', notification('stale-arrival')), 1);
  assert.deepEqual(endpoint.select('user-1')(store.getState()).data.map(({ id }) => id), ['replacement-arrival']);
  starts[0]();
  await new Promise((resolve) => setImmediate(resolve));
  await replacement.refetch().unwrap();
  assert.deepEqual(endpoint.select('user-1')(store.getState()).data.map(({ id }) => id), ['replacement-arrival']);
});

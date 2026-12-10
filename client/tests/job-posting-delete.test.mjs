import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { jobPostingsApiSlice } from '../src/features/jobPostings/jobPostingsSlice.ts';
import { commentsApiSlice } from '../src/features/comments/commentsSlice.ts';
import { waitFor } from './support/wait-for.mjs';

const { getJobPosting, getJobsCursor, deleteJobPosting, getSimilarJobs, getJobApplications } = jobPostingsApiSlice.endpoints;
const { getCommentsByJobPostingId } = commentsApiSlice.endpoints;

let store;
const originalFetch = globalThis.fetch;
afterEach(() => {
  store?.dispatch(apiSlice.util.resetApiState());
  globalThis.fetch = originalFetch;
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async () => { await tick(); await tick(); await tick(); };
const deferred = () => Promise.withResolvers();
const date = '2026-01-01T00:00:00.000Z';
const posting = (id, overrides = {}) => ({ id, title: `Title ${id}`, content: `Content ${id}`, budget: 100, area: 'Remote',
  createdAt: date, lastModified: null, upvotes: 0, downvotes: 0, isUpvoted: false, isDownvoted: false,
  author: { id: 'author-1' }, ...overrides });
const page = (items, next) => ({ jobPostings: items, pageInfo: { hasNextPage: Boolean(next), endCursor: next ?? null } });
const notFound = () => Response.json({ title: 'Not Found', status: 404, detail: 'Job posting not found' }, { status: 404 });

/**
 * A server that 404s deleted postings. `pages` maps a feed page number to its body;
 * `hold(path)` may return a deferred response for a GET.
 */
function deleteServer({ pages = { 1: page([posting('jp1'), posting('jp2')]) }, deleteStatus = 204, hold } = {}) {
  const deleted = new Set();
  const calls = [];
  store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware) });
  globalThis.fetch = async (request) => {
    const path = new URL(request.url).pathname.replace(/^\/api/, '');
    calls.push(`${request.method} ${path}`);
    const held = request.method === 'GET' ? hold?.(path) : undefined;
    if (held) return held;
    if (request.method === 'DELETE') {
      if (deleteStatus !== 204) return Response.json({ title: 'Server error' }, { status: deleteStatus });
      deleted.add(path.split('/').at(-1));
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && path === '/jobPostings/feed') {
      const { page: number } = await request.json();
      return Response.json(pages[number]);
    }
    const [, , id, child] = path.split('/');
    if (deleted.has(id)) return notFound();
    if (child === 'similar' || child === 'applications' || child === 'comments') return Response.json([]);
    return Response.json(posting(id));
  };
  return { calls, count: (call) => calls.filter((item) => item === call).length };
}

const detail = (id) => getJobPosting.select(id)(store.getState());
const feedIds = () => getJobsCursor.select(undefined)(store.getState()).data.pages.map((p) => p.jobPostings.map(({ id }) => id));
const settleAll = async () => {
  await flush();
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
  await flush();
};

test('B1-1 an unsubscribed detail is removed, and reopening it hits the network and reports 404', async () => {
  const server = deleteServer();
  await store.dispatch(getJobsCursor.initiate(undefined));
  const opened = store.dispatch(getJobPosting.initiate('jp1'));
  await opened;
  opened.unsubscribe();
  await store.dispatch(deleteJobPosting.initiate('jp1')).unwrap();
  await settleAll();
  server.calls.length = 0;
  const reopened = await store.dispatch(getJobPosting.initiate('jp1'));
  assert.equal(reopened.isError, true, 'reopening a deleted posting reports an error, not the stale entry');
  assert.equal(reopened.error.status, 404);
  assert.deepEqual(server.calls, ['GET /jobPostings/jp1']);
});

test('B1-2 a subscribed detail refetches exactly once, ends 404, and stays an error when reopened', async () => {
  const server = deleteServer();
  await store.dispatch(getJobsCursor.initiate(undefined));
  const opened = store.dispatch(getJobPosting.initiate('jp1'));
  await opened;
  await store.dispatch(deleteJobPosting.initiate('jp1')).unwrap();
  await settleAll();
  assert.equal(server.count('GET /jobPostings/jp1'), 2, 'exactly one refetch after the delete');
  assert.equal(detail('jp1').isError, true);
  assert.equal(detail('jp1').error.status, 404);
  opened.unsubscribe();
  const reopened = await store.dispatch(getJobPosting.initiate('jp1'));
  assert.equal(reopened.isError, true);
});

test('B1-3 an unsubscribed feed stays fulfilled without the posting and is not refetched', async () => {
  const server = deleteServer();
  const feed = store.dispatch(getJobsCursor.initiate(undefined));
  await feed;
  feed.unsubscribe();
  await store.dispatch(deleteJobPosting.initiate('jp1')).unwrap();
  await settleAll();
  assert.equal(getJobsCursor.select(undefined)(store.getState()).status, 'fulfilled');
  assert.deepEqual(feedIds(), [['jp2']]);
  assert.equal(server.count('POST /jobPostings/feed'), 1);
});

test('B1-4 the posting is removed from every feed page', async () => {
  deleteServer({ pages: { 1: page([posting('jp1'), posting('jp2')], 'c1'), 2: page([posting('jp1'), posting('jp3')]) } });
  await store.dispatch(getJobsCursor.initiate(undefined));
  await store.dispatch(getJobsCursor.initiate(undefined, { direction: 'forward' }));
  assert.deepEqual(feedIds(), [['jp1', 'jp2'], ['jp1', 'jp3']]);
  await store.dispatch(deleteJobPosting.initiate('jp1')).unwrap();
  await settleAll();
  assert.deepEqual(feedIds(), [['jp2'], ['jp3']]);
});

test('B1-5 similar jobs, applications and job comments refetch for the deleted posting only', async () => {
  const server = deleteServer();
  await Promise.all(['jp1', 'jp2'].flatMap((id) => [
    store.dispatch(getSimilarJobs.initiate(id)),
    store.dispatch(getJobApplications.initiate(id)),
    store.dispatch(getCommentsByJobPostingId.initiate(id)),
  ]));
  server.calls.length = 0;
  await store.dispatch(deleteJobPosting.initiate('jp1')).unwrap();
  await settleAll();
  const reads = server.calls.filter((call) => call.startsWith('GET')).sort();
  assert.deepEqual(reads, [
    'GET /jobPostings/jp1/applications',
    'GET /jobPostings/jp1/comments',
    'GET /jobPostings/jp1/similar',
  ]);
});

test('B1-6 a stale detail GET in flight during the delete is followed by one more GET that reports 404', async () => {
  const held = deferred();
  let holdNext = false;
  const server = deleteServer({ hold: (path) => (path === '/jobPostings/jp1' && holdNext ? (holdNext = false, held.promise) : undefined) });
  const opened = store.dispatch(getJobPosting.initiate('jp1'));
  await opened;
  holdNext = true;
  const stale = opened.refetch();
  await flush();
  await store.dispatch(deleteJobPosting.initiate('jp1')).unwrap();
  held.resolve(Response.json(posting('jp1')));
  await stale;
  await settleAll();
  assert.equal(server.count('GET /jobPostings/jp1'), 3);
  assert.equal(detail('jp1').isError, true);
  assert.equal(detail('jp1').error.status, 404);
});

test('B1-7 a failed delete changes nothing', async () => {
  const server = deleteServer({ deleteStatus: 500 });
  await store.dispatch(getJobsCursor.initiate(undefined));
  await store.dispatch(getJobPosting.initiate('jp1'));
  server.calls.length = 0;
  const result = await store.dispatch(deleteJobPosting.initiate('jp1'));
  assert.equal(result.error.status, 500);
  await settleAll();
  assert.deepEqual(server.calls, ['DELETE /jobPostings/jp1']);
  assert.deepEqual(feedIds(), [['jp1', 'jp2']]);
  assert.equal(detail('jp1').status, 'fulfilled');
  assert.equal(detail('jp1').data.title, 'Title jp1');
});

test('B1-8 the invalidation is delayed by an unrelated pending read, then refetches the deleted detail once', async () => {
  const held = deferred();
  const server = deleteServer({ hold: (path) => (path === '/jobPostings/jp2' ? held.promise : undefined) });
  await store.dispatch(getJobPosting.initiate('jp1'));
  const unrelated = store.dispatch(getJobPosting.initiate('jp2'));
  await flush();
  await store.dispatch(deleteJobPosting.initiate('jp1')).unwrap();
  await flush();
  // Documented: RTK delays invalidation while any request is pending.
  assert.equal(detail('jp1').status, 'fulfilled');
  held.resolve(Response.json(posting('jp2')));
  await unrelated;
  await settleAll();
  assert.equal(server.count('GET /jobPostings/jp1'), 2);
  assert.equal(detail('jp1').isError, true);
  assert.equal(detail('jp1').error.status, 404);
});

test('B1-9 the mounted applications page shows "Job not found" once the deleted posting 404s and applications fail', { timeout: 10000 }, async (t) => {
  const { parseHTML } = await import('linkedom');
  const { window } = parseHTML('<html><body><main></main></body></html>');
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  const { act, createElement: element } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { Provider } = await import('react-redux');
  const { MemoryRouter, Routes, Route } = await import('react-router-dom');
  const { default: Page } = await import('../src/views/pages/jobPostings/JobApplicationsPage.tsx');
  store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (middleware) => middleware().concat(apiSlice.middleware) });
  const mount = window.document.querySelector('main');
  const reactRoot = createRoot(mount);
  t.after(async () => {
    await act(async () => reactRoot.unmount());
    // Unmounting starts keepUnusedDataFor timers; reset again so they cannot keep the process alive.
    store.dispatch(apiSlice.util.resetApiState());
    // RTK's auto-batch notifies subscribers on a ~10 ms timer, and React reads window.event while handling it.
    // Let that timer fire while window still exists, and skip the shared afterEach reset for this store.
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    store = undefined;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  let deleted = false;
  const rows = [{ id: 'one', applicantId: 'one', jobPostingId: 'jp1', offeredCost: 190, appliedAt: date, status: 'Pending',
    applicant: { firstName: 'Stale', lastName: 'Applicant', rating: 0 } }];
  globalThis.fetch = async (request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/applications')) return deleted ? Response.json({}, { status: 500 }) : Response.json(rows);
    return deleted ? notFound() : Response.json(posting('jp1', { title: 'Stale posting title' }));
  };
  await act(async () => reactRoot.render(element(Provider, { store },
    element(MemoryRouter, { initialEntries: ['/job/jp1/applications'] }, element(Routes, {},
      element(Route, { path: '/job/:jobPostingId/applications', element: element(Page) }))))));
  await act(async () => { await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk())); });
  await waitFor(act, () => /Stale posting title/.test(mount.textContent));
  assert.match(mount.textContent, /Stale posting title/);

  deleted = true;
  await act(async () => {
    store.dispatch(apiSlice.util.invalidateTags([{ type: 'JobPosting', id: 'jp1' }, { type: 'JobApplicationList', id: 'jp1' }]));
    await flush();
    await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
    await flush();
  });
  // RTK auto-batches the rejected actions' notifications on a timer; wait for React to observe them.
  await waitFor(act, () => /Job not found/.test(mount.textContent));
  assert.equal(getJobPosting.select('jp1')(store.getState()).error?.status, 404);
  assert.equal(getJobApplications.select('jp1')(store.getState()).error?.status, 500);
  assert.match(mount.textContent, /Job not found/);
  assert.doesNotMatch(mount.textContent, /Stale posting title/);
  assert.doesNotMatch(mount.textContent, /Stale Applicant/);
});

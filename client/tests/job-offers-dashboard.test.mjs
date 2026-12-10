import test from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { jobOffersApiSlice } from '../src/features/jobs/jobOffersSlice.ts';

const deferred = () => Promise.withResolvers();

// Worker-facing offer notices link to /offers?tab=received. The page must open that tab and revalidate the
// cached received list, so an offer withdrawn since the last visit is not shown as actionable.
test('offers deep link opens the Received tab and revalidates a cached received list on entry', { timeout: 10000 }, async (t) => {
  const { parseHTML } = await import('linkedom');
  const { window } = parseHTML('<html><body><main></main></body></html>');
  // Radix Tabs uses animation frames and computed styles (for presence animations); linkedom provides neither.
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback) => setTimeout(callback, 0), cancelAnimationFrame: (id) => clearTimeout(id),
    getComputedStyle: () => ({ animationName: 'none', display: 'block' }) };
  const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  const originalFetch = globalThis.fetch;
  const { act, createElement: element } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { Provider } = await import('react-redux');
  const { MemoryRouter, Routes, Route } = await import('react-router-dom');
  const { default: Page } = await import('../src/views/pages/jobs/JobOffersDashboardPage.tsx');
  const store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (middleware) => middleware().concat(apiSlice.middleware) });
  const mount = window.document.querySelector('main');
  const reactRoot = createRoot(mount);
  t.after(async () => {
    await act(async () => reactRoot.unmount());
    store.dispatch(apiSlice.util.resetApiState());
    globalThis.fetch = originalFetch;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  const offer = (id, title) => ({ id, title, description: 'Description', budget: 900, area: 'Remote',
    createdAt: '2026-01-01T00:00:00.000Z', author: { id: 'hirer', firstName: 'Hirer', lastName: 'Test' } });
  // A received list cached during an earlier visit, before the hirer withdrew the offer.
  await store.dispatch(apiSlice.util.upsertQueryData(jobOffersApiSlice.endpoints.getReceivedJobOffers.name, undefined,
    [offer('withdrawn', 'Withdrawn since last visit')]));
  await store.dispatch(apiSlice.util.upsertQueryData(jobOffersApiSlice.endpoints.getMyJobOffers.name, undefined, []));

  const received = deferred();
  const reads = [];
  globalThis.fetch = async (request) => {
    const path = new URL(request.url).pathname;
    reads.push(`${request.method} ${path}`);
    // A fresh Response per call: a later refetch (e.g. on auth settling) must not reuse a consumed body.
    return path.endsWith('/received') ? received.promise.then((rows) => Response.json(rows)) : Response.json([]);
  };

  await act(async () => reactRoot.render(element(Provider, { store },
    element(MemoryRouter, { initialEntries: ['/offers?tab=received'] }, element(Routes, {},
      element(Route, { path: '/offers', element: element(Page) }))))));

  const selectedTab = () => mount.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? '';
  assert.match(selectedTab(), /Received/, 'the deep link selects the Received tab');
  assert.ok(reads.includes('GET /api/jobs/offers/received'), 'entering the page revalidates the cached received list');
  // Until that entry revalidation settles, the cached offer must not be actionable.
  const actionLabels = () => Array.from(mount.querySelectorAll('button')).map((item) => item.textContent.trim())
    .filter((label) => /^(Accept|Decline)/.test(label));
  assert.doesNotMatch(mount.textContent, /Withdrawn since last visit/, 'the stale cached offer is not shown during revalidation');
  assert.deepEqual(actionLabels(), [], 'no Accept or Decline action is offered before revalidation settles');

  await act(async () => {
    received.resolve([offer('current', 'Still pending')]);
    await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
    // Settle any refetch that started while the first one was finishing.
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
  });
  assert.doesNotMatch(mount.textContent, /Withdrawn since last visit/);
  assert.match(mount.textContent, /Still pending/);
});

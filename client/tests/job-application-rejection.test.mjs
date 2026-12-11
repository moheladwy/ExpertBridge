import test from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { jobsApiSlice } from '../src/features/jobs/jobsSlice.ts';
import { jobPostingsApiSlice } from '../src/features/jobPostings/jobPostingsSlice.ts';
import { waitFor } from './support/wait-for.mjs';

for (const status of [204, 409, 404]) {
  test(`reject PATCH ${status} is not retried and refreshes only the relevant list when appropriate`, async (t) => {
    const calls = [];
    const originalFetch = globalThis.fetch;
    const store = configureStore({ reducer: { api: apiSlice.reducer },
      middleware: (middleware) => middleware().concat(apiSlice.middleware) });
    t.after(() => { store.dispatch(apiSlice.util.resetApiState()); globalThis.fetch = originalFetch; });
    globalThis.fetch = async (request) => {
      calls.push([request.method, new URL(request.url).pathname, await request.text()]);
      if (request.method === 'PATCH') return status === 204 ? new Response(null, { status })
        : Response.json({ code: 'application_already_hired' }, { status });
      if (new URL(request.url).pathname.endsWith('/primary'))
        return Response.json({ id: 'primary', createdAt: '2026-01-01T00:00:00Z' });
      return Response.json([]);
    };
    await Promise.all([
      ...['primary', 'other'].map((id) => store.dispatch(jobPostingsApiSlice.endpoints.getJobApplications.initiate(id))),
      store.dispatch(jobPostingsApiSlice.endpoints.getJobPosting.initiate('primary')),
      store.dispatch(jobsApiSlice.endpoints.getMyJobs.initiate()),
    ]);
    calls.length = 0;
    const endpoint = jobsApiSlice.endpoints.rejectApplication;
    assert.equal(typeof endpoint?.initiate, 'function', 'the real rejection mutation is registered');
    const result = await store.dispatch(endpoint.initiate({ applicationId: 'app', jobPostingId: 'primary' }));
    assert.equal(result.error?.status, status === 204 ? undefined : status);
    await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
    assert.deepEqual(calls, [
      ['PATCH', '/api/jobs/applications/app/reject', ''],
      // 204, 409 and 404 all refresh the owner list so stale Hire/Reject buttons disappear.
      ['GET', '/api/jobPostings/primary/applications', ''],
    ]);
  });
}


test('owner page renders lifecycle writes only for explicitly pending rows', async (t) => {
  const { createElement: element } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { Provider } = await import('react-redux');
  const { MemoryRouter, Routes, Route } = await import('react-router-dom');
  const { default: Page } = await import('../src/views/pages/jobPostings/JobApplicationsPage.tsx');
  const store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (middleware) => middleware().concat(apiSlice.middleware) });
  t.after(() => store.dispatch(apiSlice.util.resetApiState()));
  const endpoints = jobPostingsApiSlice.endpoints;
  const date = '2026-01-01T00:00:00.000Z';
  await store.dispatch(apiSlice.util.upsertQueryData(endpoints.getJobPosting.name, 'primary', {
    id: 'primary', title: 'Posting', budget: 200, createdAt: date,
  }));
  await store.dispatch(apiSlice.util.upsertQueryData(endpoints.getJobApplications.name, 'primary', [
    { id: 'one', status: 'Pending' }, { id: 'two', status: 'Rejected' },
    { id: 'three', status: 'Hired', jobId: 'new-job', jobAvailable: true },
    // A linked job that is hidden (its details route 404s) keeps the Hired state but offers no link.
    { id: 'four', jobId: 'older-job', jobAvailable: false }, { id: 'five' },
  ].map((row) => ({ applicantId: row.id, jobPostingId: 'primary', offeredCost: 190, appliedAt: date, ...row }))));
  const markup = renderToStaticMarkup(element(Provider, { store },
    element(MemoryRouter, { initialEntries: ['/job/primary/applications'] }, element(Routes, {},
      element(Route, { path: '/job/:jobPostingId/applications', element: element(Page) })))));
  assert.match(markup, />Rejected</);
  assert.match(markup, />Pending</);
  assert.match(markup, /href="\/my-jobs\/new-job"/);
  assert.doesNotMatch(markup, /href="\/my-jobs\/older-job"/);
  assert.equal((markup.match(/>Hired</g) ?? []).length, 2);
  assert.equal((markup.match(/>Hire This Applicant</g) ?? []).length, 1);
  assert.equal((markup.match(/>Reject<\/button>/g) ?? []).length, 1);
});


const deferred = () => Promise.withResolvers();
const turn = () => new Promise((resolve) => setImmediate(resolve));

test('mounted owner page confirms, guards both actions, and preserves a confirmed rejection through stale and failed refreshes', { timeout: 10000 }, async (t) => {
  const { parseHTML } = await import('linkedom');
  const { window } = parseHTML('<html><body><main></main></body></html>');
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  const originalFetch = globalThis.fetch;
  const { act, createElement: element } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { Provider } = await import('react-redux');
  const { MemoryRouter, Routes, Route } = await import('react-router-dom');
  const { default: Page } = await import('../src/views/pages/jobPostings/JobApplicationsPage.tsx');
  const store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (middleware) => middleware().concat(apiSlice.middleware) });
  const mount = window.document.querySelector('main');
  const reactRoot = createRoot(mount);
  const pending = [];
  // Hold the page's 50 ms announcement timer so the clear-then-restore sequence is asserted deterministically,
  // not raced on a slow runner. linkedom's window timers are the global ones (RTK batches through them too),
  // so every other delay passes straight through.
  const heldAnnouncements = [];
  const realSetTimeout = window.setTimeout;
  window.setTimeout = (callback, ms, ...args) => {
    if (ms !== 50) return realSetTimeout(callback, ms, ...args);
    heldAnnouncements.push(callback);
    return { heldAnnouncement: true }; // inert handle: clearTimeout ignores it, never a real timer id
  };
  t.after(async () => {
    // Settle every held response first so a failed assertion cannot leave cleanup waiting forever.
    for (const held of pending) held.resolve(Response.json({}, { status: 500 }));
    await act(async () => reactRoot.unmount());
    store.dispatch(apiSlice.util.resetApiState());
    globalThis.fetch = originalFetch;
    window.setTimeout = realSetTimeout;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  const date = '2026-01-01T00:00:00.000Z';
  const rows = ['one', 'two', 'three'].map((id) => ({ id, applicantId: id, jobPostingId: 'primary', offeredCost: 190,
    appliedAt: date, status: 'Pending', applicant: { firstName: 'Jane', lastName: 'Test', rating: 0 } }));
  // Every applicant shares a name: the live region must still re-announce each rejection.
  const stale = deferred();
  const rejection = deferred();
  const invalidHire = deferred();
  const failedRefresh = deferred();
  const refreshRequested = deferred();
  pending.push(stale, rejection, failedRefresh, invalidHire);
  const patches = [];
  let listReads = 0;
  globalThis.fetch = async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'PATCH') {
      patches.push(path);
      if (path.endsWith('/three/accept')) return invalidHire.promise;
      if (path.endsWith('/three/reject')) return new Response(null, { status: 204 });
      return path.endsWith('/reject') ? rejection.promise
        : Response.json({ code: 'application_rejected' }, { status: 409 });
    }
    if (path.endsWith('/applications')) {
      listReads++;
      if (listReads === 2) return stale.promise;
      if (listReads === 3) { refreshRequested.resolve(); return failedRefresh.promise; }
      if (listReads > 3) return Response.json({}, { status: 500 });
      return Response.json(rows);
    }
    return Response.json({ id: 'primary', title: 'Posting', budget: 200, createdAt: date });
  };

  const list = jobPostingsApiSlice.endpoints.getJobApplications;
  const candidates = () => Array.from(mount.querySelectorAll('[data-slot="card"]')).filter((card) => card.textContent.includes('Test'));
  const button = (index, label) => Array.from(candidates()[index].querySelectorAll('button')).find((item) => item.textContent === label);
  const click = (item) => item.dispatchEvent(new window.Event('click', { bubbles: true }));
  // Compare presence as a boolean: a failing assert on a linkedom node tries to inspect the whole DOM graph.
  const has = (index, label) => button(index, label) !== undefined;
  await act(async () => reactRoot.render(element(Provider, { store },
    element(MemoryRouter, { initialEntries: ['/job/primary/applications'] }, element(Routes, {},
      element(Route, { path: '/job/:jobPostingId/applications', element: element(Page) }))))));
  await act(async () => { await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk())); });
  await waitFor(act, () => candidates().length === 3);
  assert.equal(candidates().length, 3);
  let focused;
  window.HTMLElement.prototype.focus = function focus() { focused = this; };

  let confirms = 0;
  window.confirm = () => { confirms++; return false; };
  await act(async () => { click(button(0, 'Reject')); await turn(); });
  assert.equal(confirms, 1);
  assert.deepEqual(patches, []);

  let refetch;
  window.confirm = () => { confirms++; return true; };
  await act(async () => {
    refetch = store.dispatch(list.initiate('primary', { forceRefetch: true, subscribe: false }));
    // These clicks share one render. Disabling a button in React state alone is not a guard.
    click(button(0, 'Reject'));
    click(button(0, 'Hire This Applicant'));
    click(button(0, 'Reject'));
    await turn();
  });
  assert.equal(confirms, 2);
  assert.deepEqual(patches, ['/api/jobs/applications/one/reject']);
  // The in-flight action says so; both actions stay disabled until it settles.
  assert.equal(has(0, 'Reject'), false);
  assert.equal(button(0, 'Rejecting…')?.disabled, true);
  assert.equal(button(0, 'Rejecting…')?.getAttribute('aria-busy'), 'true');
  assert.equal(button(0, 'Hire This Applicant')?.disabled, true);
  assert.equal(button(0, 'Hire This Applicant')?.getAttribute('aria-busy'), null);

  await act(async () => {
    rejection.resolve(new Response(null, { status: 204 }));
    await Promise.all(store.dispatch(apiSlice.util.getRunningMutationsThunk()));
  });
  assert.match(candidates()[0].textContent, /Rejected/);
  assert.equal(has(0, 'Hire This Applicant'), false);
  assert.equal(has(0, 'Reject'), false);
  // The clicked button is gone: move focus to the row's stable status and announce the outcome.
  assert.equal(focused?.textContent, 'Rejected');
  assert.equal(Boolean(focused && candidates()[0].contains(focused)), true, 'focus stays on the rejected row');
  const announced = () => mount.querySelector('[aria-live="polite"]')?.textContent ?? '';
  // The region is cleared first and the message restored in a later task, so repeated text is a real change.
  const nextTask = () => act(async () => { for (const restore of heldAnnouncements.splice(0)) restore(); });
  assert.equal(announced(), '');
  await nextTask();
  assert.equal(announced(), 'Rejected the application from Jane Test.');
  assert.equal(listReads, 2, 'older GET is still outstanding');
  await act(async () => {
    stale.resolve(Response.json(rows));
    await refetch;
    await refreshRequested.promise;
  });
  assert.equal(listReads, 3, 'rejection schedules list revalidation');
  assert.match(candidates()[0].textContent, /Rejected/);
  assert.equal(has(0, 'Reject'), false);
  await act(async () => {
    const visibleToSubscribers = new Promise((resolve) => {
      const unsubscribe = store.subscribe(() => {
        if (list.select('primary')(store.getState()).error?.status === 500) {
          unsubscribe();
          resolve();
        }
      });
    });
    failedRefresh.resolve(Response.json({}, { status: 500 }));
    await visibleToSubscribers;
  });
  assert.equal(list.select('primary')(store.getState()).error?.status, 500);
  assert.match(candidates()[0].textContent, /Rejected/);
  assert.match(mount.querySelector('[role="status"]')?.textContent ?? '', /Could not refresh/);

  await act(async () => {
    click(button(1, 'Hire This Applicant'));
    await turn();
    await Promise.all(store.dispatch(apiSlice.util.getRunningMutationsThunk()));
  });
  assert.deepEqual(patches, ['/api/jobs/applications/one/reject', '/api/jobs/applications/two/accept']);
  assert.match(candidates()[1].querySelector('[role="alert"]').textContent, /already rejected/);

  // A 400 explains itself: show the server's message instead of the generic retry text.
  await act(async () => { click(button(2, 'Hire This Applicant')); await turn(); });
  assert.equal(button(2, 'Hiring…')?.getAttribute('aria-busy'), 'true');
  const reason = 'The application has an offered cost with more than two decimal places and cannot be accepted.';
  await act(async () => {
    invalidHire.resolve(Response.json({ title: 'An error occurred while processing your request.', status: 400,
      message: reason }, { status: 400 }));
    await Promise.all(store.dispatch(apiSlice.util.getRunningMutationsThunk()));
  });
  assert.equal(candidates()[2].querySelector('[role="alert"]')?.textContent, reason);
  assert.equal(button(2, 'Hire This Applicant')?.disabled, false);

  // Every successful rejection must change the live region's text, or screen readers announce only the first.
  await act(async () => {
    click(button(2, 'Reject'));
    await turn();
    await Promise.all(store.dispatch(apiSlice.util.getRunningMutationsThunk()));
  });
  assert.equal(patches.at(-1), '/api/jobs/applications/three/reject');
  assert.match(candidates()[2].textContent, /Rejected/);
  assert.equal(announced(), '', 'the same text is cleared before it is announced again');
  await nextTask();
  assert.equal(announced(), 'Rejected the application from Jane Test.');
});

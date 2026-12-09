import test from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { jobsApiSlice } from '../src/features/jobs/jobsSlice.ts';
import { jobPostingsApiSlice } from '../src/features/jobPostings/jobPostingsSlice.ts';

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
    { id: 'three', status: 'Hired', jobId: 'new-job' }, { id: 'four', jobId: 'older-job' }, { id: 'five' },
  ].map((row) => ({ applicantId: row.id, jobPostingId: 'primary', offeredCost: 190, appliedAt: date, ...row }))));
  const markup = renderToStaticMarkup(element(Provider, { store },
    element(MemoryRouter, { initialEntries: ['/job/primary/applications'] }, element(Routes, {},
      element(Route, { path: '/job/:jobPostingId/applications', element: element(Page) })))));
  assert.match(markup, />Rejected</);
  assert.match(markup, />Pending</);
  assert.match(markup, /href="\/my-jobs\/new-job"/);
  assert.match(markup, /href="\/my-jobs\/older-job"/);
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
  t.after(async () => {
    await act(async () => reactRoot.unmount());
    store.dispatch(apiSlice.util.resetApiState());
    globalThis.fetch = originalFetch;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });

  const date = '2026-01-01T00:00:00.000Z';
  const rows = ['one', 'two'].map((id) => ({ id, applicantId: id, jobPostingId: 'primary', offeredCost: 190,
    appliedAt: date, status: 'Pending', applicant: { firstName: id, lastName: 'Test', rating: 0 } }));
  const stale = deferred();
  const rejection = deferred();
  const failedRefresh = deferred();
  const refreshRequested = deferred();
  const patches = [];
  let listReads = 0;
  globalThis.fetch = async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'PATCH') {
      patches.push(path);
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
  await act(async () => reactRoot.render(element(Provider, { store },
    element(MemoryRouter, { initialEntries: ['/job/primary/applications'] }, element(Routes, {},
      element(Route, { path: '/job/:jobPostingId/applications', element: element(Page) }))))));
  await act(async () => { await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk())); });
  assert.equal(candidates().length, 2);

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
  assert.equal(button(0, 'Reject').disabled, true);

  await act(async () => {
    rejection.resolve(new Response(null, { status: 204 }));
    await Promise.all(store.dispatch(apiSlice.util.getRunningMutationsThunk()));
  });
  assert.match(candidates()[0].textContent, /Rejected/);
  assert.equal(button(0, 'Hire This Applicant'), undefined);
  assert.equal(button(0, 'Reject'), undefined);
  assert.equal(listReads, 2, 'older GET is still outstanding');
  await act(async () => {
    stale.resolve(Response.json(rows));
    await refetch;
    await refreshRequested.promise;
  });
  assert.equal(listReads, 3, 'rejection schedules list revalidation');
  assert.match(candidates()[0].textContent, /Rejected/);
  assert.equal(button(0, 'Reject'), undefined);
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
});

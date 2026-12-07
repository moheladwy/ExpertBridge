import test from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { jobsApiSlice, getJobLifecycleAction } from '../src/features/jobs/jobsSlice.ts';

const job = (status) => ({
  id: 'job-1', title: 'Repair the gate', description: 'Fix it', chatId: 'chat-1',
  actualCost: 100, area: 'Remote', startedAt: null, endedAt: null,
  isPaid: false, isCompleted: status === 'Completed', updatedAt: null,
  authorId: 'hirer-1', workerId: 'worker-1', status,
  author: { id: 'hirer-1', firstName: 'Hirer', lastName: 'One' },
  worker: { id: 'worker-1', firstName: 'Worker', lastName: 'One' },
});

test('lifecycle action is determined by participant and backend status', () => {
  assert.deepEqual(getJobLifecycleAction('Accepted', true), {
    status: 'InProgress', label: 'Start job',
  });
  assert.deepEqual(getJobLifecycleAction('InProgress', true), {
    status: 'PendingClientApproval', label: 'Submit for hirer review',
  });
  assert.deepEqual(getJobLifecycleAction('PendingClientApproval', false), {
    status: 'Completed', label: 'Approve completion',
  });
  assert.equal(getJobLifecycleAction('PendingClientApproval', true), null);
  assert.equal(getJobLifecycleAction('Accepted', false), null);
  assert.equal(getJobLifecycleAction('Completed', false), null);
});

test('updating lifecycle status sends the wire status and refreshes job caches', async () => {
  let current = job('PendingClientApproval');
  const requests = [];
  globalThis.fetch = async (request, init = {}) => {
    const url = request.url ?? String(request);
    const method = init.method ?? request.method ?? 'GET';
    const body = init.body ?? (method === 'PATCH' ? await request.clone().text() : undefined);
    requests.push({ url, method, body });
    if (url.endsWith('/jobs/job-1/status')) {
      current = job(JSON.parse(body).status);
      return Response.json(current);
    }
    if (url.endsWith('/jobs/job-1')) return Response.json(current);
    if (url.endsWith('/jobs')) return Response.json([current]);
    throw new Error(`Unexpected request: ${url}`);
  };
  const store = configureStore({
    reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware),
  });
  await Promise.all([
    store.dispatch(jobsApiSlice.endpoints.getJobById.initiate('job-1')),
    store.dispatch(jobsApiSlice.endpoints.getMyJobs.initiate()),
  ]);

  await store.dispatch(jobsApiSlice.endpoints.updateJobStatus.initiate({
    jobId: 'job-1', status: 'Completed',
  })).unwrap();
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(requests.some(({ url, method, body }) =>
    url.endsWith('/jobs/job-1/status') && method === 'PATCH' &&
    JSON.stringify(JSON.parse(body)) === JSON.stringify({ status: 'Completed' }),
  ));
  assert.equal(jobsApiSlice.endpoints.getJobById.select('job-1')(store.getState()).data.status, 'Completed');
  assert.equal(jobsApiSlice.endpoints.getMyJobs.select()(store.getState()).data[0].status, 'Completed');
  store.dispatch(apiSlice.util.resetApiState());
});

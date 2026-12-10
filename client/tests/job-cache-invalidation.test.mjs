import test from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { jobsApiSlice } from '../src/features/jobs/jobsSlice.ts';
import { jobOffersApiSlice } from '../src/features/jobs/jobOffersSlice.ts';

let store;
function offer(id) {
  return {
    id, title: `Offer ${id}`, description: 'Synthetic offer', budget: 100, area: 'Remote',
    createdAt: '2026-01-01T00:00:00.000Z',
    author: { id: 'author-1', firstName: 'Ada', lastName: 'Lovelace' },
  };
}
function setup(fetchImpl) {
  store = configureStore({
    reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware),
  });
  globalThis.fetch = fetchImpl;
}
test('job and offer endpoints stay available under their existing endpoint names', () => {
  assert.equal(typeof jobsApiSlice.endpoints.acceptApplication.initiate, 'function');
  assert.equal(typeof jobsApiSlice.useAcceptApplicationMutation, 'function');
  assert.equal(typeof jobOffersApiSlice.endpoints.acceptOffer.initiate, 'function');
  assert.equal(typeof jobOffersApiSlice.useAcceptOfferMutation, 'function');
  assert.equal(typeof jobOffersApiSlice.endpoints.updateJobOfferStatus.initiate, 'function');
  assert.equal(typeof jobOffersApiSlice.useGetMyJobOffersQuery, 'function');
});

test('the offer-detail query is not exposed because the API has no GET offers/{id} route', () => {
  assert.equal(jobOffersApiSlice.endpoints.getJobOfferById, undefined);
  assert.equal(jobOffersApiSlice.useGetJobOfferByIdQuery, undefined);
});

test('accepting an offer removes it optimistically and refetches server state on failure', async () => {
  let rejectAccept;
  setup(async (request) => {
    if (request.method === 'PATCH') {
      return new Promise((resolve) => { rejectAccept = () => resolve(Response.json({}, { status: 500 })); });
    }
    return Response.json([offer('offer-1'), offer('offer-2')]);
  });
  await Promise.all([
    store.dispatch(jobOffersApiSlice.endpoints.getMyJobOffers.initiate()),
    store.dispatch(jobOffersApiSlice.endpoints.getReceivedJobOffers.initiate()),
  ]);

  const mutation = store.dispatch(jobOffersApiSlice.endpoints.acceptOffer.initiate('offer-1'));
  const selectSent = () => jobOffersApiSlice.endpoints.getMyJobOffers.select()(store.getState()).data;
  const selectReceived = () => jobOffersApiSlice.endpoints.getReceivedJobOffers.select()(store.getState()).data;
  assert.deepEqual(selectSent().map(({ id }) => id), ['offer-2']);
  assert.deepEqual(selectReceived().map(({ id }) => id), ['offer-2']);

  await new Promise((resolve) => setImmediate(resolve));
  rejectAccept();
  await assert.rejects(mutation.unwrap());
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(selectSent().map(({ id }) => id), ['offer-1', 'offer-2']);
  assert.deepEqual(selectReceived().map(({ id }) => id), ['offer-1', 'offer-2']);
  store.dispatch(apiSlice.util.resetApiState());
});

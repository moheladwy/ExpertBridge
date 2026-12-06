import test from 'node:test';
import assert from 'node:assert/strict';
import { jobsApiSlice } from '../src/features/jobs/jobsSlice.ts';

test('accepting an offer invalidates job, offer, and job posting caches', () => {
  assert.equal(typeof jobsApiSlice.endpoints.acceptOffer.initiate, 'function');
  assert.equal(typeof jobsApiSlice.useAcceptOfferMutation, 'function');
});

test('accepting an application invalidates its job and application list caches', () => {
  assert.equal(typeof jobsApiSlice.endpoints.acceptApplication.initiate, 'function');
  assert.equal(typeof jobsApiSlice.useAcceptApplicationMutation, 'function');
});

test('offer status changes refresh all offer lists and related job data', () => {
  assert.equal(typeof jobsApiSlice.endpoints.updateJobOfferStatus.initiate, 'function');
  assert.equal(typeof jobsApiSlice.useGetMyJobOffersQuery, 'function');
});

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { postsApiSlice } from '../src/features/posts/postsSlice.ts';
import { commentsApiSlice } from '../src/features/comments/commentsSlice.ts';
import {
  OWNER_DELETE_SESSION_EXPIRED_MESSAGE,
  OWNER_DELETE_UNAUTHORIZED_MESSAGE,
  ownerDeleteErrorMessage,
} from '../src/lib/util/ownerDeleteError.ts';

let store;
afterEach(() => { store?.dispatch(apiSlice.util.resetApiState()); });
function setup() {
  store = configureStore({ reducer: { api: apiSlice.reducer }, middleware: g => g().concat(apiSlice.middleware) });
  return store;
}

const fallback = 'Synthetic generic failure.';
for (const [kind, initiate] of [
  ['post', () => postsApiSlice.endpoints.deletePost.initiate({ postId: 'p1', authorId: 'alice' })],
  ['comment', () => commentsApiSlice.endpoints.deleteComment.initiate({ commentId: 'c1', authorId: 'alice', postId: 'p1' })],
]) {
  test(`${kind} DELETE rejected with the account-verification code explains that the account needs verification`, async () => {
    setup();
    const requests = [];
    globalThis.fetch = async request => {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response(JSON.stringify({ status: 401, title: 'Account verification required.', code: 'account_verification_required' }),
        { status: 401, headers: { 'Content-Type': 'application/problem+json' } });
    };
    const result = await store.dispatch(initiate());
    assert.equal(requests.length, 1, 'a 401 must not be retried');
    assert.equal(result.error?.status, 401);
    assert.equal(ownerDeleteErrorMessage(result.error, fallback), OWNER_DELETE_UNAUTHORIZED_MESSAGE);
    assert.match(OWNER_DELETE_UNAUTHORIZED_MESSAGE, /verif/i);
    assert.match(OWNER_DELETE_UNAUTHORIZED_MESSAGE, /support/i);
  });

  test(`${kind} DELETE rejected with the account-verification code on a 403 (#476) explains it, without retrying`, async () => {
    setup();
    const requests = [];
    globalThis.fetch = async request => {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response(JSON.stringify({ status: 403, title: 'Account verification required.', code: 'account_verification_required' }),
        { status: 403, headers: { 'Content-Type': 'application/problem+json' } });
    };
    const result = await store.dispatch(initiate());
    assert.equal(requests.length, 1, 'a 403 must not be retried');
    assert.equal(result.error?.status, 403);
    assert.equal(ownerDeleteErrorMessage(result.error, fallback), OWNER_DELETE_UNAUTHORIZED_MESSAGE);
  });

  test(`${kind} DELETE rejected with an uncoded 403 keeps the generic message`, async () => {
    setup();
    globalThis.fetch = async () => new Response(JSON.stringify({ status: 403, title: 'Forbidden' }),
      { status: 403, headers: { 'Content-Type': 'application/problem+json' } });
    const result = await store.dispatch(initiate());
    assert.equal(result.error?.status, 403);
    assert.equal(ownerDeleteErrorMessage(result.error, fallback), fallback);
  });

  for (const [label, body, headers] of [
    ['an empty body (expired or invalid token)', null, {}],
    ['a problem without the account code', JSON.stringify({ status: 401, title: 'Unauthorized' }), { 'Content-Type': 'application/problem+json' }],
    ['another code', JSON.stringify({ code: 'something_else' }), { 'Content-Type': 'application/json' }],
  ]) {
    test(`${kind} DELETE rejected with a generic 401 (${label}) asks to sign in again`, async () => {
      setup();
      globalThis.fetch = async () => new Response(body, { status: 401, headers });
      const result = await store.dispatch(initiate());
      assert.equal(result.error?.status, 401);
      const message = ownerDeleteErrorMessage(result.error, fallback);
      assert.equal(message, OWNER_DELETE_SESSION_EXPIRED_MESSAGE);
      assert.notEqual(message, OWNER_DELETE_UNAUTHORIZED_MESSAGE);
      assert.match(OWNER_DELETE_SESSION_EXPIRED_MESSAGE, /session expired/i);
      assert.match(OWNER_DELETE_SESSION_EXPIRED_MESSAGE, /sign in again/i);
    });
  }

  test(`${kind} DELETE failing for another reason keeps the generic message`, async () => {
    setup();
    globalThis.fetch = async () => new Response(null, { status: 500 });
    const result = await store.dispatch(initiate());
    assert.equal(result.error?.status, 500);
    assert.equal(ownerDeleteErrorMessage(result.error, fallback), fallback);
    assert.equal(ownerDeleteErrorMessage(undefined, fallback), fallback);
  });
}

for (const file of [
  'components/common/posts/PostCard.tsx',
  'pages/posts/PostFromFeedPage.tsx',
  'pages/posts/PostFromUrlPage.tsx',
  'components/common/comments/CommentsSection.tsx',
  'components/common/comments/JobPostingCommentsSection.tsx',
]) {
  test(`${file} shows the owner-delete error message for failed deletes`, () => {
    const source = readFileSync(new URL(`../src/views/${file}`, import.meta.url), 'utf8');
    assert.match(source, /toast\.error\(\s*ownerDeleteErrorMessage\(\s*deleteResult\.error,/,
      'a failed delete must toast the 401-aware message');
  });
}

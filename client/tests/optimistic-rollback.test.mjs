import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { setupListeners } from '@reduxjs/toolkit/query';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { sessionToken } from '../src/features/api/session.ts';
import { jobPostingsApiSlice } from '../src/features/jobPostings/jobPostingsSlice.ts';
import { postsApiSlice } from '../src/features/posts/postsSlice.ts';
import { commentsApiSlice } from '../src/features/comments/commentsSlice.ts';
import { searchApiSlice } from '../src/features/search/searchSlice.ts';
import { inspectOptimisticRegistry } from '../src/features/api/optimisticEntity.ts';

const J = jobPostingsApiSlice.endpoints;
const P = postsApiSlice.endpoints;
const C = commentsApiSlice.endpoints;
const S = searchApiSlice.endpoints;

let store;
const stores = [];
const originalFetch = globalThis.fetch;
afterEach(() => {
  for (const each of stores.splice(0)) each.dispatch(apiSlice.util.resetApiState());
  globalThis.fetch = originalFetch;
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async () => { await tick(); await tick(); await tick(); };
const settle = async () => { for (let i = 0; i < 4; i += 1) await flush(); };
const deferred = () => Promise.withResolvers();

// ---------- fixtures ----------

const date = '2026-01-01T00:00:00.000Z';
const neutral = { upvotes: 0, downvotes: 0, isUpvoted: false, isDownvoted: false };
const author = { id: 'author-1', firstName: 'Ada', lastName: 'Lovelace' };
const posting = (id, overrides = {}) => ({ id, title: 'T0', content: 'C0', budget: 1, area: 'A0', createdAt: date,
  lastModified: null, author, ...neutral, ...overrides });
const post = (id, overrides = {}) => ({ id, title: 'T0', content: 'C0', createdAt: date, lastModified: null, author,
  medias: [], tags: [], comments: 0, ...neutral, ...overrides });
const comment = (id, overrides = {}) => ({ id, authorId: 'author-1', author, content: 'C0', createdAt: date,
  medias: [], replies: [], ...neutral, ...overrides });
const VOTE = ['upvotes', 'downvotes', 'isUpvoted', 'isDownvoted'];

// ---------- network double ----------

/** Records calls in arrival order; PATCHes are held until the test responds to them, in send order. */
function network() {
  const calls = [];
  const patches = [];
  const holds = new Map();
  const routes = new Map();
  const fetchImpl = async (request) => {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, '');
    calls.push(`${request.method} ${path}`);
    if (request.method === 'PATCH') {
      const response = deferred();
      patches.push({ path, body: await request.text(),
        respond: (status, body = {}) => response.resolve(Response.json(body, { status })) });
      return response.promise;
    }
    const held = holds.get(path)?.find((hold) => !hold.used);
    if (held) {
      held.used = true;
      return held.response.promise;
    }
    const route = routes.get(`${request.method} ${path}`);
    if (!route) return Response.json({ title: 'Not Found' }, { status: 404 });
    const answer = await route(request.method === 'POST' ? await request.json() : undefined);
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return {
    calls, patches,
    route(call, answer) { routes.set(call, typeof answer === 'function' ? answer : () => answer); },
    /** The next request to `path` waits until `release(path, …)`. */
    hold(path) {
      const hold = { response: deferred(), used: false, released: false };
      holds.set(path, [...(holds.get(path) ?? []), hold]);
      return hold;
    },
    release(path, body, status = 200) {
      const hold = holds.get(path)?.find((each) => !each.released);
      if (!hold) return;
      hold.released = true;
      hold.response.resolve(Response.json(body, { status }));
    },
    count(call) { return calls.filter((each) => each === call).length; },
    install() { globalThis.fetch = fetchImpl; },
  };
}

function makeStore() {
  const created = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware) });
  stores.push(created);
  return created;
}

// ---------- variants: feed/list + detail copies of one entity ----------

const feedBody = (key, rows, next) => ({ [key]: rows, pageInfo: { hasNextPage: Boolean(next), endCursor: next ?? null } });
const rowsOf = (data, id) => (data ? [data].filter((row) => row.id === id) : []);

const VARIANTS = {
  job: {
    id: 'jp1', make: (o) => posting('jp1', o), editField: 'title', detailPath: '/jobPostings/jp1',
    routes(net, server) {
      net.route('POST /jobPostings/feed', (body) => server.pages?.[body.page]
        ?? feedBody('jobPostings', [server.feed ?? server.entity]));
      net.route('GET /jobPostings/jp1', () => server.detail?.() ?? server.entity);
    },
    copies: [
      { prime: (st) => st.dispatch(J.getJobsCursor.initiate(undefined)),
        rows: (st) => J.getJobsCursor.select(undefined)(st.getState()).data?.pages
          .flatMap((page) => page.jobPostings).filter((row) => row.id === 'jp1') ?? [] },
      { prime: (st) => st.dispatch(J.getJobPosting.initiate('jp1')),
        rows: (st) => rowsOf(J.getJobPosting.select('jp1')(st.getState()).data, 'jp1') },
    ],
    vote: (dir, arg) => (dir === 'up' ? J.upvoteJobPosting : J.downvoteJobPosting).initiate(arg),
    edit: (fields) => J.updateJobPosting.initiate({ postingId: 'jp1', ...fields }),
  },
  post: {
    id: 'p1', make: (o) => post('p1', o), editField: 'title', detailPath: '/posts/p1',
    routes(net, server) {
      net.route('POST /posts/feed', (body) => server.pages?.[body.page] ?? feedBody('posts', [server.feed ?? server.entity]));
      net.route('GET /posts/p1', () => server.detail?.() ?? server.entity);
    },
    copies: [
      { prime: (st) => st.dispatch(P.getPostsCursor.initiate(undefined)),
        rows: (st) => P.getPostsCursor.select(undefined)(st.getState()).data?.pages
          .flatMap((page) => page.posts).filter((row) => row.id === 'p1') ?? [] },
      { prime: (st) => st.dispatch(P.getPost.initiate('p1')),
        rows: (st) => rowsOf(P.getPost.select('p1')(st.getState()).data, 'p1') },
    ],
    vote: (dir, arg) => (dir === 'up' ? P.upvotePost : P.downvotePost).initiate(arg),
    edit: (fields) => P.updatePost.initiate({ postId: 'p1', ...fields }),
  },
};
for (const [name, parent, listEndpoint, listPath] of [
  ['postComment', { postId: 'p1' }, C.getCommentsByPostId, '/posts/p1/comments'],
  ['jobComment', { jobPostingId: 'jp1' }, C.getCommentsByJobPostingId, '/jobPostings/jp1/comments'],
]) {
  const listArg = parent.postId ?? parent.jobPostingId;
  VARIANTS[name] = {
    id: 'c1', make: (o) => comment('c1', { ...parent, ...o }), editField: 'content', detailPath: '/comments/c1',
    routes(net, server) {
      net.route(`GET ${listPath}`, () => [server.feed ?? server.entity]);
      net.route('GET /comments/c1', () => server.detail?.() ?? server.entity);
    },
    copies: [
      { prime: (st) => st.dispatch(listEndpoint.initiate(listArg)),
        rows: (st) => listEndpoint.select(listArg)(st.getState()).data?.filter((row) => row.id === 'c1') ?? [] },
      { prime: (st) => st.dispatch(C.getComment.initiate('c1')),
        rows: (st) => rowsOf(C.getComment.select('c1')(st.getState()).data, 'c1') },
    ],
    vote: (dir, arg) => (dir === 'up' ? C.upvoteComment : C.downvoteComment).initiate(arg),
    edit: (fields) => C.updateComment.initiate({ commentId: 'c1', authorId: 'author-1', ...parent, content: 'C0', ...fields }),
  };
}
const ALL = ['job', 'post', 'postComment', 'jobComment'];

function scenario(name, overrides = {}) {
  const v = VARIANTS[name];
  const net = network();
  const server = { entity: v.make(overrides) };
  v.routes(net, server);
  net.install();
  const st = makeStore();
  store = st;
  const s = {
    v, net, server, store: st,
    async prime() {
      const subscriptions = v.copies.map((copy) => copy.prime(st));
      await Promise.all(subscriptions);
      await flush();
      return subscriptions;
    },
    occurrences: () => v.copies.flatMap((copy) => copy.rows(st)),
    clicked: () => s.occurrences()[0],
    vote: (dir, arg = s.clicked()) => st.dispatch(v.vote(dir, arg)),
    edit: (fields) => st.dispatch(v.edit(fields)),
    detailGets: () => net.count(`GET ${v.detailPath}`),
    forceDetail: () => st.dispatch(apiSlice.endpoints[detailEndpointOf(name)].initiate(v.id, { forceRefetch: true, subscribe: false })),
  };
  return s;
}
const detailEndpointOf = (name) => ({ job: 'getJobPosting', post: 'getPost' })[name] ?? 'getComment';

const pick = (row, fields) => Object.fromEntries(fields.map((field) => [field, row[field]]));
/** Asserts that every cached occurrence of the entity shows `expected`. */
function expectEverywhere(occurrences, expected, message) {
  const fields = Object.keys(expected);
  const actual = occurrences.map((row) => pick(row, fields));
  assert.ok(actual.length > 0, `${message}: no cached occurrences`);
  assert.deepEqual(actual, actual.map(() => expected), message);
}
const flagOf = (dir) => (dir === 'up' ? ['upvotes', 'isUpvoted'] : ['downvotes', 'isDownvoted']);

// ---------- A1-A9: votes ----------

for (const name of ALL) {
  test(`A1 same-key requests serialize and other keys do not (${name})`, async () => {
    const s = scenario(name);
    await s.prime();
    s.vote('up');
    s.vote('up');
    await flush();
    assert.equal(s.net.patches.length, 1, 'a second same-key PATCH waits for the first');
    s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
    await settle();
    assert.equal(s.net.patches.length, 2, 'the queued PATCH is sent once the first settles');
    s.net.patches[1].respond(200, s.v.make());
    await settle();
    const before = s.net.patches.length;
    s.vote('up');
    s.edit({ [s.v.editField]: 'X' });
    await flush();
    assert.equal(s.net.patches.length - before, 2, 'a vote and an edit on one id run in parallel');
    const others = s.net.patches.length;
    s.vote('up', { ...s.clicked(), id: 'other-1' });
    s.vote('up', { ...s.clicked(), id: 'other-2' });
    await flush();
    assert.equal(s.net.patches.length - others, 2, 'two ids run in parallel');
  });

  for (const dir of ['up', 'down']) {
    test(`A2 same-direction race keeps the surviving intent (${name}, ${dir})`, async () => {
      const [count, flag] = flagOf(dir);
      const s = scenario(name);
      await s.prime();
      s.vote(dir);
      s.vote(dir, s.clicked());
      await flush();
      s.net.patches[0].respond(500);
      await settle();
      expectEverywhere(s.occurrences(), { [count]: 1, [flag]: true }, 'after A fails, B is still shown');
      s.server.entity = s.v.make({ [count]: 1, [flag]: true });
      s.net.patches[1].respond(200, s.v.make({ [count]: 1, [flag]: true }));
      await settle();
      expectEverywhere(s.occurrences(), { [count]: 1, [flag]: true }, 'final');
    });

    test(`A6 a lone success shows the server values and runs the transform (${name}, ${dir})`, async () => {
      const [count, flag] = flagOf(dir);
      const s = scenario(name);
      await s.prime();
      const mutation = s.vote(dir);
      await flush();
      s.net.patches[0].respond(200, s.v.make({ [count]: 7, [flag]: true, createdAt: '2026-01-01T00:00:00Z' }));
      const result = await mutation.unwrap();
      await flush();
      expectEverywhere(s.occurrences(), { [count]: 7, [flag]: true }, 'every copy shows the server count');
      assert.equal(result.createdAt, '2026-01-01T00:00:00.000Z', 'the vote response transform still runs');
    });
  }

  test(`A6 an edit's result is returned untransformed (${name})`, async () => {
    const s = scenario(name);
    await s.prime();
    const mutation = s.edit({ [s.v.editField]: 'X' });
    await flush();
    s.net.patches[0].respond(200, s.v.make({ [s.v.editField]: 'X', createdAt: '2026-01-01T00:00:00Z' }));
    const result = await mutation.unwrap();
    assert.equal(result.createdAt, '2026-01-01T00:00:00Z');
  });

  test(`A5 an all-failed group restores the original values (${name})`, async () => {
    const s = scenario(name);
    await s.prime();
    s.vote('up');
    s.vote('up', s.clicked());
    await flush();
    s.net.hold(s.v.detailPath);
    s.net.patches[0].respond(500);
    await settle();
    s.net.patches[1].respond(500);
    await settle();
    expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, 'rolled back before the reconcile lands');
    s.net.release(s.v.detailPath, s.v.make());
    await settle();
    expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, 'after the reconcile');
  });

  test(`A7 a lone failure rolls back immediately (${name})`, async () => {
    const s = scenario(name);
    await s.prime();
    s.vote('up');
    await flush();
    s.net.hold(s.v.detailPath);
    s.net.patches[0].respond(500);
    await settle();
    expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, 'rolled back');
  });

  test(`A8 a failure sends exactly one reconcile GET and fans it out (${name})`, async () => {
    const s = scenario(name);
    await s.prime();
    const primed = s.detailGets();
    s.vote('up');
    await flush();
    s.server.entity = s.v.make({ upvotes: 3 });
    s.net.patches[0].respond(500);
    await settle();
    assert.equal(s.detailGets() - primed, 1, 'one reconcile GET');
    expectEverywhere(s.occurrences(), { upvotes: 3, isUpvoted: false }, 'fanned out to every copy');
  });

  test(`A8 a failed reconcile keeps the rolled-back state (${name})`, async () => {
    const s = scenario(name);
    await s.prime();
    s.vote('up');
    await flush();
    s.server.detail = () => Response.json({}, { status: 500 });
    s.net.patches[0].respond(500);
    await settle();
    expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, 'rolled back');
  });

  test(`A10 edit race: the surviving edit is shown everywhere (${name})`, async () => {
    const field = VARIANTS[name].editField;
    const s = scenario(name);
    await s.prime();
    s.edit({ [field]: 'B1' });
    s.edit({ [field]: 'B2' });
    await flush();
    if (name === 'job') { s.net.hold('/jobPostings/feed'); s.net.hold('/jobPostings/jp1'); }
    s.net.patches[0].respond(500);
    await settle();
    s.server.entity = s.v.make({ [field]: 'B2' });
    s.net.patches[1].respond(200, s.v.make({ [field]: 'B2' }));
    await settle();
    expectEverywhere(s.occurrences(), { [field]: 'B2' }, 'B2 before any refetch lands');
    if (name === 'job') {
      s.net.release('/jobPostings/feed', feedBody('jobPostings', [s.server.entity]));
      s.net.release('/jobPostings/jp1', s.server.entity);
      await settle();
      expectEverywhere(s.occurrences(), { [field]: 'B2' }, 'still B2 after the refetches');
    }
  });

  test(`A11 failed edits, lone and all-failed, restore the original (${name})`, async () => {
    const field = VARIANTS[name].editField;
    const s = scenario(name);
    await s.prime();
    s.edit({ [field]: 'X' });
    await flush();
    s.net.patches[0].respond(500);
    await settle();
    expectEverywhere(s.occurrences(), { [field]: field === 'title' ? 'T0' : 'C0' }, 'lone failure');
    s.edit({ [field]: 'Y1' });
    s.edit({ [field]: 'Y2' });
    await flush();
    s.net.patches[1].respond(500);
    await settle();
    s.net.patches[2].respond(500);
    await settle();
    expectEverywhere(s.occurrences(), { [field]: field === 'title' ? 'T0' : 'C0' }, 'all failed');
  });
}

for (const name of ['job', 'post']) {
  test(`A2b opposite-direction races (${name})`, async () => {
    // (i) start downvoted: A up, B down, A fails, B succeeds
    let s = scenario(name, { downvotes: 1, isDownvoted: true });
    await s.prime();
    s.vote('up');
    s.vote('down', s.clicked());
    await flush();
    s.net.patches[0].respond(500);
    await settle();
    expectEverywhere(s.occurrences(), neutral, '(i) after A fails');
    s.server.entity = s.v.make();
    s.net.patches[1].respond(200, s.v.make());
    await settle();
    expectEverywhere(s.occurrences(), neutral, '(i) final');
    // (ii) start upvoted: A down, B up
    s = scenario(name, { upvotes: 1, isUpvoted: true });
    await s.prime();
    s.vote('down');
    s.vote('up', s.clicked());
    await flush();
    s.net.patches[0].respond(500);
    await settle();
    expectEverywhere(s.occurrences(), neutral, '(ii) after A fails');
    s.server.entity = s.v.make();
    s.net.patches[1].respond(200, s.v.make());
    await settle();
    expectEverywhere(s.occurrences(), neutral, '(ii) final');
    // (iii) start neutral: A up, B down
    s = scenario(name);
    await s.prime();
    s.vote('up');
    s.vote('down', s.clicked());
    await flush();
    s.net.patches[0].respond(500);
    await settle();
    const downvoted = { upvotes: 0, downvotes: 1, isUpvoted: false, isDownvoted: true };
    expectEverywhere(s.occurrences(), downvoted, '(iii) after A fails');
    s.server.entity = s.v.make({ downvotes: 1, isDownvoted: true });
    s.net.patches[1].respond(200, s.v.make({ downvotes: 1, isDownvoted: true }));
    await settle();
    expectEverywhere(s.occurrences(), downvoted, '(iii) final');
  });

  test(`A9 a stale argument on a double click still toggles twice (${name})`, async () => {
    const s = scenario(name);
    await s.prime();
    const original = s.clicked();
    s.vote('up', original);
    s.vote('up', original);
    await flush();
    expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, 'both intents applied');
  });
}

test('A3 a click issued between a failure and the next settle is folded in (job)', async () => {
  const s = scenario('job');
  await s.prime();
  s.vote('up');
  s.vote('up', s.clicked());
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  s.vote('up', s.clicked());
  await flush();
  expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, 'after C');
  s.server.entity = s.v.make();
  s.net.patches[1].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  s.net.patches[2].respond(200, s.v.make());
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, 'final');
});

test('A4 a success followed by a failure keeps the success (job)', async () => {
  const s = scenario('job');
  await s.prime();
  s.vote('up');
  s.vote('up', s.clicked());
  await flush();
  s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  s.server.entity = s.v.make({ upvotes: 1, isUpvoted: true });
  s.net.patches[1].respond(500);
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 1, isUpvoted: true }, 'final');
});

test('A12 a failed updateJobPosting sends only the reconcile GET', async () => {
  const s = scenario('job');
  await s.prime();
  s.net.calls.length = 0;
  s.edit({ title: 'X' });
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  assert.deepEqual(s.net.calls, ['PATCH /jobPostings/jp1', 'GET /jobPostings/jp1']);
});

// ---------- A13-A17: reads and copies ----------

test('A13 a read that lands while groups are active shows the overlay (post)', async () => {
  // (a) a pending vote
  let s = scenario('post');
  await s.prime();
  s.vote('up');
  await flush();
  s.net.hold('/posts/p1');
  s.forceDetail();
  await flush();
  s.net.release('/posts/p1', s.v.make());
  await flush();
  expectEverywhere(s.occurrences(), { upvotes: 1, isUpvoted: true }, '(a) the overlay is re-applied at once');
  // (b) a pending vote and a pending edit, a stale read between their settles
  s = scenario('post');
  await s.prime();
  s.vote('up');
  s.edit({ title: 'X' });
  await flush();
  s.net.hold('/posts/p1');
  s.forceDetail();
  await flush();
  s.net.release('/posts/p1', s.v.make());
  await flush();
  const expected = { upvotes: 1, isUpvoted: true, title: 'X' };
  expectEverywhere(s.occurrences(), expected, '(b) after the stale read');
  s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  expectEverywhere(s.occurrences(), expected, '(b) after the vote settles');
  s.net.patches[1].respond(200, s.v.make({ upvotes: 1, isUpvoted: true, title: 'X' }));
  await settle();
  expectEverywhere(s.occurrences(), expected, '(b) after the edit settles');
});

for (const name of ['postComment', 'jobComment']) {
  test(`A14 reply votes patch every nested copy (${name})`, async () => {
    const parentKey = name === 'postComment' ? { postId: 'p1' } : { jobPostingId: 'jp1' };
    const listPath = name === 'postComment' ? '/posts/p1/comments' : '/jobPostings/jp1/comments';
    const list = name === 'postComment' ? C.getCommentsByPostId : C.getCommentsByJobPostingId;
    const listArg = name === 'postComment' ? 'p1' : 'jp1';
    const setupReply = () => {
      const net = network();
      const server = { reply: comment('r1', { ...parentKey, parentCommentId: 'c1' }) };
      const parent = () => comment('c1', { ...parentKey, replies: [server.reply] });
      net.route(`GET ${listPath}`, () => [parent()]);
      net.route('GET /comments/c1', () => parent());
      net.route('GET /comments/r1', () => server.reply);
      net.install();
      const st = makeStore();
      store = st;
      const nested = () => [
        ...(list.select(listArg)(st.getState()).data?.flatMap((row) => row.replies ?? []) ?? []),
        ...(C.getComment.select('c1')(st.getState()).data?.replies ?? []),
      ].filter((row) => row.id === 'r1');
      return { net, server, st, nested };
    };
    // lone success
    let r = setupReply();
    await Promise.all([r.st.dispatch(list.initiate(listArg)), r.st.dispatch(C.getComment.initiate('c1'))]);
    r.st.dispatch(C.upvoteComment.initiate(r.nested()[0]));
    await flush();
    r.net.patches[0].respond(200, { ...r.server.reply, upvotes: 7, isUpvoted: true });
    await settle();
    expectEverywhere(r.nested(), { upvotes: 7, isUpvoted: true }, 'lone success');
    // same-direction race
    r = setupReply();
    await Promise.all([r.st.dispatch(list.initiate(listArg)), r.st.dispatch(C.getComment.initiate('c1'))]);
    r.st.dispatch(C.upvoteComment.initiate(r.nested()[0]));
    r.st.dispatch(C.upvoteComment.initiate(r.nested()[0]));
    await flush();
    r.net.patches[0].respond(500);
    await settle();
    expectEverywhere(r.nested(), { upvotes: 1, isUpvoted: true }, 'race: after A fails');
    r.server.reply = { ...r.server.reply, upvotes: 1, isUpvoted: true };
    r.net.patches[1].respond(200, r.server.reply);
    await settle();
    expectEverywhere(r.nested(), { upvotes: 1, isUpvoted: true }, 'race: final');
  });
}

for (const name of ['job', 'post']) {
  test(`A15 search copies are patched (${name})`, async () => {
    const searchCopy = name === 'job'
      ? { path: 'GET /search/jobs', prime: (st) => st.dispatch(S.searchJobPosts.initiate({ query: 'x' })),
        rows: (st) => [S.searchJobPosts.select({ query: 'x' })(st.getState()).data?.entities.jp1].filter(Boolean) }
      : { path: 'GET /search/posts', prime: (st) => st.dispatch(S.searchPosts.initiate('x')),
        rows: (st) => [S.searchPosts.select('x')(st.getState()).data?.entities.p1].filter(Boolean) };
    for (const outcome of ['success', 'failure']) {
      const s = scenario(name);
      s.net.route(searchCopy.path, () => [s.server.entity]);
      await s.prime();
      await searchCopy.prime(s.store);
      s.vote('up');
      await flush();
      if (outcome === 'success') {
        s.net.patches[0].respond(200, s.v.make({ upvotes: 7, isUpvoted: true }));
        await settle();
        expectEverywhere(searchCopy.rows(s.store), { upvotes: 7, isUpvoted: true }, 'search copy after success');
      } else {
        s.net.patches[0].respond(500);
        await settle();
        expectEverywhere(searchCopy.rows(s.store), { upvotes: 0, isUpvoted: false }, 'search copy after failure');
      }
    }
  });

  test(`A16 duplicate rows across feed pages are all patched (${name})`, async () => {
    const s = scenario(name);
    const key = name === 'job' ? 'jobPostings' : 'posts';
    const other = name === 'job' ? posting('other') : post('other');
    s.server.pages = { 1: feedBody(key, [s.server.entity, other], 'cursor-1'), 2: feedBody(key, [s.server.entity]) };
    await s.prime();
    const feed = name === 'job' ? J.getJobsCursor : P.getPostsCursor;
    await s.store.dispatch(feed.initiate(undefined, { direction: 'forward' }));
    s.vote('up');
    await flush();
    expectEverywhere(s.occurrences(), { upvotes: 1, isUpvoted: true }, 'pending on both pages');
    assert.equal(s.occurrences().length, 3);
    s.net.patches[0].respond(200, s.v.make({ upvotes: 7, isUpvoted: true }));
    await settle();
    expectEverywhere(s.occurrences(), { upvotes: 7, isUpvoted: true }, 'server value on both pages');
  });
}

for (const name of ['job', 'postComment']) {
  test(`A17 missing and pending copies (${name})`, async () => {
    // (a) no caches at all
    let s = scenario(name);
    assert.doesNotThrow(() => s.vote('up', s.v.make()));
    await flush();
    assert.equal(s.net.patches.length, 1);
    s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
    await settle();
    // (b) list only, detail pending; (c) the detail lands while the group is pending
    s = scenario(name);
    await s.v.copies[0].prime(s.store);
    s.net.hold(s.v.detailPath);
    s.v.copies[1].prime(s.store);
    await flush();
    s.vote('up');
    await flush();
    expectEverywhere(s.v.copies[0].rows(s.store), { upvotes: 1, isUpvoted: true }, '(b) the cached copy is patched');
    s.net.release(s.v.detailPath, s.v.make());
    await flush();
    expectEverywhere(s.v.copies[1].rows(s.store), { upvotes: 1, isUpvoted: true }, '(c) the overlay is re-applied');
  });
}

// ---------- A18-A26: sessions, stores, guards, reconcile ----------

test('A18 a reset abandons the group without sending queued requests or reconciling (job)', async () => {
  // (a) A in flight, B queued
  let s = scenario('job');
  await s.prime();
  const a = s.vote('up');
  const b = s.vote('up', s.clicked());
  await flush();
  s.store.dispatch(apiSlice.util.resetApiState());
  await assert.rejects(a.unwrap());
  await assert.rejects(b.unwrap());
  await s.prime();
  const reads = s.net.calls.filter((call) => !call.startsWith('PATCH')).length;
  s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  assert.equal(s.net.patches.length, 1, '(a) the queued request is never sent');
  assert.equal(s.net.calls.filter((call) => !call.startsWith('PATCH')).length, reads, '(a) no extra GET');
  expectEverywhere(s.occurrences(), { upvotes: 0, isUpvoted: false }, '(a) caches unchanged');
  // (b) a reset while the reconcile waits on a running detail GET
  s = scenario('job');
  await s.prime();
  s.vote('up');
  await flush();
  s.net.hold('/jobPostings/jp1');
  s.forceDetail();
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  const gets = s.detailGets();
  s.store.dispatch(apiSlice.util.resetApiState());
  s.net.release('/jobPostings/jp1', s.v.make());
  await settle();
  assert.equal(s.detailGets(), gets, '(b) no further GET');
  assert.equal(J.getJobPosting.select('jp1')(s.store.getState()).status, 'uninitialized');
});

test('A19 groups are isolated per store', async () => {
  const s = scenario('job');
  await s.prime();
  s.vote('up');
  await flush();
  const second = makeStore();
  await Promise.all(s.v.copies.map((copy) => copy.prime(second)));
  const row = s.v.copies[0].rows(second)[0];
  second.dispatch(J.upvoteJobPosting.initiate(row));
  await flush();
  assert.equal(s.net.patches.length, 2, 'the second store is not queued behind the first');
  expectEverywhere(s.v.copies.flatMap((copy) => copy.rows(second)), { upvotes: 1, isUpvoted: true }, 'store 2 seeds itself');
  expectEverywhere(s.occurrences(), { upvotes: 1, isUpvoted: true }, 'store 1 unchanged');
});

test('A20 an old GET landing after the success cannot show pre-mutation values (job)', async () => {
  // (i) one intent: the old read lands after the success
  let s = scenario('job');
  await s.prime();
  s.net.hold('/jobPostings/jp1');
  s.forceDetail();
  await flush();
  s.vote('up');
  await flush();
  s.net.patches[0].respond(200, s.v.make({ upvotes: 7, isUpvoted: true }));
  await settle();
  s.net.release('/jobPostings/jp1', s.v.make());
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 7, isUpvoted: true }, '(i)');
  // (ii) two intents: an old read lands between the settles, another after the drain
  s = scenario('job', { upvotes: 6 });
  await s.prime();
  s.net.hold('/jobPostings/jp1');
  s.forceDetail();
  await flush();
  s.vote('up');
  s.vote('up', s.clicked());
  await flush();
  s.net.patches[0].respond(200, s.v.make({ upvotes: 8, isUpvoted: true }));
  await settle();
  s.net.release('/jobPostings/jp1', s.v.make({ upvotes: 3 }));
  await flush();
  expectEverywhere(s.occurrences(), { upvotes: 7, isUpvoted: false }, '(ii) display re-applied between settles');
  s.net.hold('/jobPostings/jp1');
  s.forceDetail();
  await flush();
  s.net.patches[1].respond(200, s.v.make({ upvotes: 7 }));
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 7, isUpvoted: false }, '(ii) after the drain');
  s.net.release('/jobPostings/jp1', s.v.make({ upvotes: 3 }));
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 7, isUpvoted: false }, '(ii) an old read after the drain');
});

test('R4-1 guards apply as one list in installation order, so the later reconcile guard wins (job)', async () => {
  const s = scenario('job');
  await s.prime();
  s.net.hold('/jobPostings/feed');
  const staleFeed = s.store.dispatch(J.getJobsCursor.initiate(undefined, { forceRefetch: true, subscribe: false }));
  await flush();
  s.vote('up');
  s.vote('up', s.clicked());
  await flush();
  s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  // The reconcile after B's failure reads 5: other users voted meanwhile.
  s.server.entity = s.v.make({ upvotes: 5, isUpvoted: true });
  s.net.patches[1].respond(500);
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 5, isUpvoted: true }, 'after the reconcile');
  // A feed read that started before the drain lands last: the success guard (1) and then the reconcile guard (5).
  s.net.release('/jobPostings/feed', feedBody('jobPostings', [s.v.make()]));
  await staleFeed;
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 5, isUpvoted: true }, 'the stale feed read');
});

test('A21 a newer group that drains first wins over an older reconcile (job)', async () => {
  const s = scenario('job');
  await s.prime();
  s.vote('up');
  await flush();
  s.net.hold('/jobPostings/jp1');
  s.net.patches[0].respond(500);
  await settle();
  s.vote('up', s.clicked());
  await flush();
  s.net.patches[1].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  s.net.release('/jobPostings/jp1', s.v.make());
  await settle();
  expectEverywhere(s.occurrences(), { upvotes: 1, isUpvoted: true }, 'final');
});

test('A22 each copy restores its own preimage, refreshed by a mid-group read (job)', async () => {
  for (const withRead of [false, true]) {
    const s = scenario('job');
    s.server.feed = s.v.make({ upvotes: 0 });
    s.server.entity = s.v.make({ upvotes: 4 });
    await s.prime();
    s.vote('up', s.v.copies[0].rows(s.store)[0]);
    await flush();
    expectEverywhere(s.occurrences(), { upvotes: 1, isUpvoted: true }, 'pending');
    if (withRead) {
      s.server.entity = s.v.make({ upvotes: 5 });
      await s.forceDetail();
      await flush();
      expectEverywhere(s.occurrences(), { upvotes: 1, isUpvoted: true }, 'display re-applied over the read');
    }
    s.server.detail = () => Response.json({}, { status: 500 });
    s.net.patches[0].respond(500);
    await settle();
    assert.deepEqual(s.occurrences().map(({ upvotes }) => upvotes), [0, withRead ? 5 : 4]);
  }
});

test('A23 partial edits on disjoint fields (job, post)', async () => {
  // (i) job: two successes, invalidation reads held
  let s = scenario('job');
  await s.prime();
  s.edit({ title: ' t1 ' });
  s.edit({ budget: 50 });
  await flush();
  for (const path of ['/jobPostings/feed', '/jobPostings/jp1']) { s.net.hold(path); s.net.hold(path); }
  s.net.patches[0].respond(200, s.v.make({ title: 't1' }));
  await settle();
  s.net.patches[1].respond(200, s.v.make({ title: 't1', budget: 50 }));
  await settle();
  expectEverywhere(s.occurrences(), { title: 't1', budget: 50 }, '(i)');
  // (ii) post: the first succeeds, the second fails, the reconcile fails
  s = scenario('post');
  await s.prime();
  s.edit({ title: ' t1 ' });
  s.edit({ content: 'C2' });
  await flush();
  s.server.detail = () => Response.json({}, { status: 500 });
  s.net.patches[0].respond(200, s.v.make({ title: 't1' }));
  await settle();
  s.net.patches[1].respond(500);
  await settle();
  expectEverywhere(s.occurrences(), { title: 't1', content: 'C0' }, '(ii)');
});

test('A24 two failed groups back to back get exactly one trailing reconcile (job)', async () => {
  // (a) the second group fails after the first group's reconcile GET was sent
  let s = scenario('job');
  await s.prime();
  const primed = s.detailGets();
  s.vote('up');
  await flush();
  s.net.hold('/jobPostings/jp1');
  s.net.patches[0].respond(500);
  await settle();
  assert.equal(s.detailGets() - primed, 1, '(a) the first reconcile GET is sent');
  s.vote('up', s.clicked());
  await flush();
  s.net.patches[1].respond(500);
  await settle();
  assert.equal(s.detailGets() - primed, 1, '(a) the second trigger waits for the read in flight');
  s.net.release('/jobPostings/jp1', s.v.make());
  await settle();
  assert.equal(s.detailGets() - primed, 2, '(a) exactly one more GET');
  // (b) component refetches between the waits (GPT N5)
  s = scenario('job');
  const [, detail] = await s.prime();
  const before = s.detailGets();
  s.vote('up');
  await flush();
  s.net.hold('/jobPostings/jp1');
  s.net.hold('/jobPostings/jp1');
  const first = detail.refetch();
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  s.vote('up', s.clicked());
  await flush();
  first.then(() => { detail.refetch(); s.net.patches[1].respond(500); });
  s.net.release('/jobPostings/jp1', s.v.make());
  await settle();
  s.net.release('/jobPostings/jp1', s.v.make());
  await settle();
  assert.equal(s.detailGets() - before, 3, '(b) two component reads plus one trailing reconcile');
});

test('A25 a manual abort of a queued vote counts as a failure (job)', async () => {
  const s = scenario('job');
  await s.prime();
  const primed = s.detailGets();
  s.vote('up');
  const queued = s.vote('up', s.clicked());
  await flush();
  queued.abort();
  await flush();
  s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  assert.equal(s.net.patches.length, 1, 'the aborted request is never sent');
  assert.equal(s.detailGets() - primed, 1, 'one reconcile GET');
});

// A26: infinite appends against the real getJobsCursor. Carried pages are snapshots, never server data.
function feedScenario(pages) {
  const s = scenario('job');
  s.server.pages = pages;
  s.server.detail = () => Response.json({}, { status: 500 });
  s.feed = () => J.getJobsCursor.select(undefined)(s.store.getState()).data.pages
    .map((page) => page.jobPostings.filter((row) => row.id === 'jp1').map((row) => pick(row, VOTE)));
  s.upvotes = () => s.feed().flat().map(({ upvotes }) => upvotes);
  s.next = () => s.store.dispatch(J.getJobsCursor.initiate(undefined, { direction: 'forward' }));
  return s;
}

test('A26 (i) an append that lands while the vote is pending never becomes the preimage', async () => {
  const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1')], 'c1'), 2: feedBody('jobPostings', [posting('jp2')]) });
  await s.v.copies[0].prime(s.store);
  s.vote('up');
  await flush();
  assert.deepEqual(s.upvotes(), [1]);
  await s.next();
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  assert.deepEqual(s.upvotes(), [0]);
});

test('A26 (ii) an append that straddles the failure cannot resurrect the optimistic value', async () => {
  for (const reconcile of ['held', 'failed']) {
    const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1')], 'c1'), 2: feedBody('jobPostings', [posting('jp2')]) });
    if (reconcile === 'held') s.server.detail = undefined;
    await s.v.copies[0].prime(s.store);
    s.vote('up');
    await flush();
    s.net.hold('/jobPostings/feed');
    const next = s.next();
    await flush();
    if (reconcile === 'held') s.net.hold('/jobPostings/jp1');
    s.net.patches[0].respond(500);
    await settle();
    assert.deepEqual(s.upvotes(), [0], `${reconcile}: after the failure`);
    s.net.release('/jobPostings/feed', feedBody('jobPostings', [posting('jp2')]));
    await next;
    await settle();
    assert.deepEqual(s.upvotes(), [0], `${reconcile}: after the append`);
  }
});

test('A26 (iii) duplicate occurrences each keep their own preimage', async () => {
  const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1')], 'c1'), 2: feedBody('jobPostings', [posting('jp1', { upvotes: 4 })]) });
  await s.v.copies[0].prime(s.store);
  await s.next();
  s.vote('up');
  await flush();
  assert.deepEqual(s.upvotes(), [1, 1], 'pending display on both pages');
  s.net.patches[0].respond(500);
  await settle();
  assert.deepEqual(s.upvotes(), [0, 4], 'each occurrence restored');
});

test('A26 (iv) up then down with an append between the intents, both failing, ends neutral', async () => {
  const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1')], 'c1'), 2: feedBody('jobPostings', [posting('jp2')]) });
  await s.v.copies[0].prime(s.store);
  s.vote('up');
  await flush();
  s.net.hold('/jobPostings/feed');
  const next = s.next();
  await flush();
  s.vote('down', s.clicked());
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  s.net.patches[1].respond(500);
  await settle();
  assert.deepEqual(s.feed()[0], [neutral], 'rolled back');
  s.net.release('/jobPostings/feed', feedBody('jobPostings', [posting('jp2')]));
  await next;
  await settle();
  assert.deepEqual(s.feed()[0], [neutral], 'the carried page keeps the rollback');
});

test('A26 (v) duplicate pages with two failed intents stay restored after a late append', async () => {
  const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1')], 'c1'),
    2: feedBody('jobPostings', [posting('jp1', { upvotes: 4 })], 'c2'), 3: feedBody('jobPostings', [posting('jp2')]) });
  await s.v.copies[0].prime(s.store);
  await s.next();
  const clicked = s.clicked();
  s.vote('up', clicked);
  s.vote('up', clicked);
  await flush();
  s.net.hold('/jobPostings/feed');
  const next = s.next();
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  s.net.patches[1].respond(500);
  await settle();
  assert.deepEqual(s.upvotes(), [0, 4], 'restored');
  s.net.release('/jobPostings/feed', feedBody('jobPostings', [posting('jp2')]));
  await next;
  await settle();
  assert.deepEqual(s.upvotes(), [0, 4], 'still restored after the append');
});

// ---------- CodeRabbit review (#460) ----------

const feedIdsOf = (st) => J.getJobsCursor.select(undefined)(st.getState()).data.pages
  .map((page) => page.jobPostings.map(({ id }) => id));
const feedRow = (st, id) => J.getJobsCursor.select(undefined)(st.getState()).data.pages
  .flatMap((page) => page.jobPostings).find((row) => row.id === id);
const searchRow = (st, id) => S.searchJobPosts.select({ query: 'x' })(st.getState()).data?.entities[id];

/** The lifecycle `dispatch` the helper registries are keyed by (shared by queryFn and onQueryStarted). */
const probeApi = apiSlice.injectEndpoints({ endpoints: (builder) => ({
  registryProbe: builder.query({ queryFn: (_arg, api) => ({ data: { dispatch: api.dispatch } }) }),
}) });
async function lifecycleDispatch(st) {
  const probe = st.dispatch(probeApi.endpoints.registryProbe.initiate(undefined));
  const { data } = await probe;
  probe.unsubscribe();
  return data.dispatch;
}

test('CR1 deleting another row on the page keeps the rollback key of a failed vote', async () => {
  const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1'), posting('jp2')]) });
  s.net.route('DELETE /jobPostings/jp1', () => new Response(null, { status: 204 }));
  await s.v.copies[0].prime(s.store);
  s.store.dispatch(J.upvoteJobPosting.initiate(feedRow(s.store, 'jp2')));
  await flush();
  assert.equal(feedRow(s.store, 'jp2').upvotes, 1);
  await s.store.dispatch(J.deleteJobPosting.initiate('jp1')).unwrap();
  await settle();
  assert.deepEqual(feedIdsOf(s.store), [['jp2']], 'B shifted to position 0');
  s.net.patches[0].respond(500);
  await settle();
  // GET /jobPostings/jp2 has no route, so the reconcile fails (404) and the rollback must stand on its own.
  assert.deepEqual(pick(feedRow(s.store, 'jp2'), VOTE), neutral);
});

test('CR2 records for an evicted cache entry and retired epochs are released', async () => {
  const s = scenario('job');
  s.net.route('GET /search/jobs', () => [s.server.entity]);
  await s.prime();
  const search = s.store.dispatch(S.searchJobPosts.initiate({ query: 'x' }));
  await search;
  s.vote('up');
  await flush();
  s.net.patches[0].respond(200, s.v.make({ upvotes: 1, isUpvoted: true }));
  await settle();
  const dispatch = await lifecycleDispatch(s.store);
  assert.ok(inspectOptimisticRegistry({ dispatch }).written.some((key) => key.includes('searchJobPosts')),
    'the vote wrote into the search copy');
  search.unsubscribe();
  s.store.dispatch(apiSlice.internalActions.removeQueryResult({ queryCacheKey: search.queryCacheKey }));
  await s.forceDetail();
  await settle();
  const registry = inspectOptimisticRegistry({ dispatch });
  assert.deepEqual(registry.written.filter((key) => key.includes('searchJobPosts')), [], 'search records released');
  assert.ok(registry.written.some((key) => key.includes('getJobsCursor')), 'live copies keep their records');
  assert.deepEqual(registry.epochs, [], 'no group or reconcile needs an epoch');
});

test('CR3 a newer edit discards an older reconcile only for the fields it touched', async () => {
  const s = scenario('job');
  s.net.route('GET /search/jobs', () => [s.server.entity]);
  await s.prime();
  await s.store.dispatch(S.searchJobPosts.initiate({ query: 'x' }));
  s.edit({ budget: 50 });
  await flush();
  // The budget PATCH commits but reports failure; the reconcile GET is held.
  s.server.entity = s.v.make({ budget: 50 });
  s.net.hold('/jobPostings/jp1');
  s.net.hold('/jobPostings/jp1');
  s.net.hold('/jobPostings/feed');
  s.net.patches[0].respond(500);
  await settle();
  s.edit({ title: 'X' });
  await flush();
  s.server.entity = s.v.make({ budget: 50, title: 'X' });
  s.net.patches[1].respond(200, s.server.entity);
  await settle();
  s.net.release('/jobPostings/jp1', s.v.make({ budget: 50 }));
  await settle();
  const copies = [...s.occurrences(), searchRow(s.store, 'jp1')];
  assert.equal(copies.length, 3);
  assert.deepEqual(copies.map((row) => pick(row, ['budget', 'title'])), copies.map(() => ({ budget: 50, title: 'X' })));
});

test('CR4 a search that started while the reconcile waited shows the reconciled count', async () => {
  const s = scenario('job');
  s.net.route('GET /search/jobs', () => [s.server.entity]);
  await s.prime();
  await s.store.dispatch(S.searchJobPosts.initiate({ query: 'x' }));
  s.vote('up');
  await flush();
  s.net.hold('/jobPostings/jp1');
  s.forceDetail();
  await flush();
  s.net.patches[0].respond(500);
  await settle();
  // The reconcile is waiting on the pending detail GET; a search starts now and captures the old count.
  s.net.hold('/search/jobs');
  const staleSearch = s.store.dispatch(S.searchJobPosts.initiate({ query: 'x' }, { forceRefetch: true, subscribe: false }));
  await flush();
  s.server.entity = s.v.make({ upvotes: 3 });
  s.net.release('/jobPostings/jp1', s.v.make());
  await settle();
  assert.equal(J.getJobPosting.select('jp1')(s.store.getState()).data.upvotes, 3, 'the reconcile read the newer count');
  s.net.release('/search/jobs', [s.v.make()]);
  await staleSearch;
  await settle();
  assert.equal(searchRow(s.store, 'jp1').upvotes, 3);
});

test('CR6 a posting deleted while a feed append is in flight does not come back', async () => {
  const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1'), posting('jp2')], 'c1'),
    2: feedBody('jobPostings', [posting('jp3')]) });
  s.net.route('DELETE /jobPostings/jp1', () => new Response(null, { status: 204 }));
  await s.v.copies[0].prime(s.store);
  s.net.hold('/jobPostings/feed');
  const next = s.next();
  await flush();
  await s.store.dispatch(J.deleteJobPosting.initiate('jp1')).unwrap();
  await flush();
  assert.deepEqual(feedIdsOf(s.store), [['jp2']], 'the immediate filter');
  // Freeze any feed refetch, so only the append itself is observed.
  s.net.hold('/jobPostings/feed');
  s.net.hold('/jobPostings/feed');
  s.net.release('/jobPostings/feed', feedBody('jobPostings', [posting('jp3')]));
  await next;
  await settle();
  assert.deepEqual(feedIdsOf(s.store), [['jp2'], ['jp3']]);
});

test('CR6 (unsubscribed) the feed keeps its loaded pages when a posting is deleted during an append', async () => {
  const s = feedScenario({ 1: feedBody('jobPostings', [posting('jp1'), posting('jp2')], 'c1'),
    2: feedBody('jobPostings', [posting('jp3')]) });
  s.net.route('DELETE /jobPostings/jp1', () => new Response(null, { status: 204 }));
  const feed = s.v.copies[0].prime(s.store);
  await feed;
  s.net.hold('/jobPostings/feed');
  const next = s.next();
  await flush();
  // The user opens the posting: the feed loses its subscribers while the append is still in flight.
  feed.unsubscribe();
  next.unsubscribe();
  await s.store.dispatch(J.deleteJobPosting.initiate('jp1')).unwrap();
  await flush();
  assert.deepEqual(feedIdsOf(s.store), [['jp2']], 'the immediate filter');
  s.net.release('/jobPostings/feed', feedBody('jobPostings', [posting('jp3')]));
  await next;
  await settle();
  const entry = J.getJobsCursor.select(undefined)(s.store.getState());
  assert.equal(entry.status, 'fulfilled', 'the unsubscribed feed entry survives the delete');
  assert.deepEqual(feedIdsOf(s.store), [['jp2'], ['jp3']]);
  assert.equal(s.net.count('POST /jobPostings/feed'), 2, 'no refetch from page 1');
});

test('A27 the session token survives focus and online events', async () => {
  const s = scenario('job');
  const token = sessionToken(s.store);
  await flush();
  let actions;
  const unsubscribe = setupListeners(s.store.dispatch, (_dispatch, creators) => { actions = creators; return () => {}; });
  // The sentinel subscription pins both options to false, so enabling them on createApi can never roll the token.
  const subscriptions = s.store.dispatch(apiSlice.internalActions.internal_getRTKQSubscriptions())
    .getSubscriptions().get('apiSession(undefined)');
  assert.deepEqual([...subscriptions.values()], [{ refetchOnFocus: false, refetchOnReconnect: false }]);
  s.store.dispatch(actions.onFocus());
  s.store.dispatch(actions.onOnline());
  await flush();
  assert.equal(sessionToken(s.store), token);
  unsubscribe();
});

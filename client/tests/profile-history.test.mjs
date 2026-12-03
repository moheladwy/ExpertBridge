import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { postsApiSlice } from '../src/features/posts/postsSlice.ts';
import { commentsApiSlice } from '../src/features/comments/commentsSlice.ts';

let store;
afterEach(() => { store?.dispatch(apiSlice.util.resetApiState()); });
function setup() {
  store = configureStore({ reducer: { api: apiSlice.reducer }, middleware: g => g().concat(apiSlice.middleware) });
  return store;
}

for (const name of ['MyProfilePage', 'UserProfilePage']) {
  test(`${name} does not subscribe eagerly to unbounded histories`, () => {
    const source = readFileSync(new URL(`../src/views/pages/profile/${name}.tsx`, import.meta.url), 'utf8');
    assert.equal(/useGetAllPostsByProfileIdQuery|useGetCommentsByUserIdQuery/.test(source), false, 'profile page still subscribes to an unbounded history');
    assert.match(source, /activeTab === "questions"/);
    assert.match(source, /activeTab === "answers"/);
    assert.match(source, /ProfilePostsHistory/);
    assert.match(source, /ProfileCommentsHistory/);
  });
}

test('baseline characterization: both legacy endpoints request entire histories', async () => {
  setup();
  const urls = [];
  globalThis.fetch = async request => {
    urls.push(request.url);
    return Response.json([]);
  };
  await Promise.all([
    store.dispatch(postsApiSlice.endpoints.getAllPostsByProfileId.initiate('synthetic-profile')),
    store.dispatch(commentsApiSlice.endpoints.getCommentsByUserId.initiate('synthetic-profile')),
  ]);
  assert.deepEqual(urls.sort(), [
    'https://synthetic.invalid/api/profiles/synthetic-profile/comments',
    'https://synthetic.invalid/api/profiles/synthetic-profile/posts',
  ]);
});

const author = { id: 'alice', firstName: 'Synthetic', lastName: 'Author' };
const post = (id = 'p1') => ({ id, author, title: id, content: 'Synthetic post', createdAt: '2026-01-01T00:00:00Z', upvotes: 4, downvotes: 1, comments: 0, tags: [], medias: [] });
const comment = (id = 'c1') => ({ ...post(id), authorId: 'alice', postId: 'other-authors-post', postTitle: 'Title supplied by server' });
const paged = (data, currentPage = 1, hasNextPage = false) => ({ data, pagination: { currentPage, pageSize: 20, totalItems: 501, totalPages: hasNextPage ? 26 : currentPage, hasNextPage, hasPreviousPage: currentPage > 1 } });

for (const [kind, endpoint, item] of [
  ['posts', postsApiSlice.endpoints.getProfilePostsPaged, post],
  ['comments', commentsApiSlice.endpoints.getProfileCommentsPaged, comment],
]) {
  test(`${kind}: bounded first page, append, next-page failure/retry, final page and separate profile caches`, async () => {
    setup();
    const requests = [];
    let fail = true;
    globalThis.fetch = async request => {
      const url = new URL(request.url);
      assert.equal(url.origin, 'https://synthetic.invalid');
      requests.push(url);
      assert.equal(url.searchParams.get('pageSize'), '20');
      assert.equal(url.searchParams.get('sortBy'), 'createdAt');
      assert.equal(url.searchParams.get('order'), 'desc');
      const page = Number(url.searchParams.get('page'));
      if (page === 2 && fail) return Response.json({}, { status: 500 });
      return Response.json(paged([item(`${kind}-${page}`)], page, page === 1));
    };
    const args = { profileId: 'alice' };
    await store.dispatch(endpoint.initiate(args));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].pathname, `/api/profiles/alice/${kind}/paged`);
    assert.equal(requests[0].searchParams.get('page'), '1');
    const loadMore = () => store.dispatch(endpoint.initiate(args, { direction: 'forward' }));
    await loadMore();
    assert.equal(endpoint.select(args)(store.getState()).isError, true);
    assert.equal(endpoint.select(args)(store.getState()).isFetchNextPageError, true);
    assert.equal(endpoint.select(args)(store.getState()).data.pages.length, 1);
    fail = false;
    await loadMore();
    const result = endpoint.select(args)(store.getState());
    assert.deepEqual(result.data.pageParams, [1, 2]);
    assert.equal(result.data.pages[1].data[0].id, `${kind}-2`);
    if (kind === 'comments') assert.equal(result.data.pages[0].data[0].postTitle, 'Title supplied by server');
    await loadMore();
    assert.equal(requests.length, 3, 'no request after the final page');
    assert.equal(endpoint.select({ profileId: 'bob' })(store.getState()).data, undefined);
    await store.dispatch(endpoint.initiate({ profileId: 'bob' }));
    assert.equal(requests.at(-1).pathname, `/api/profiles/bob/${kind}/paged`);
    assert.equal(endpoint.select(args)(store.getState()).data.pages.length, 2);
  });

  test(`${kind}: empty page terminates and explicit sort options reach the server`, async () => {
    setup();
    const args = { profileId: 'empty', sortBy: 'popularity', order: 'asc', pageSize: 10 };
    const urls = [];
    globalThis.fetch = async request => { urls.push(new URL(request.url)); return Response.json(paged([])); };
    await store.dispatch(endpoint.initiate(args));
    await store.dispatch(endpoint.initiate(args, { direction: 'forward' }));
    assert.equal(urls.length, 1);
    assert.equal(urls[0].searchParams.get('sortBy'), 'popularity');
    assert.equal(urls[0].searchParams.get('order'), 'asc');
    assert.equal(urls[0].searchParams.get('pageSize'), '10');
  });
}

const { flattenProfileHistory } = await import('../src/features/profiles/profileHistory.ts');
test('overlapping pages deduplicate without reordering server results', () => {
  assert.deepEqual(flattenProfileHistory([paged([post('z'), post('a')]), paged([post('a'), post('b')])]).map(p => p.id), ['z', 'a', 'b']);
});

const { profilesApiSlice } = await import('../src/features/profiles/profilesSlice.ts');
async function finishRefetches() {
  await new Promise(resolve => setImmediate(resolve));
  await Promise.all(store.dispatch(apiSlice.util.getRunningQueriesThunk()));
}
for (const [kind, api, mutations] of [
  ['posts', postsApiSlice, {
    createPost: { title: 'new', content: 'new' },
    updatePost: { postId: 'p1', title: 'edited' },
    deletePost: { postId: 'p1', authorId: 'alice' },
    upvotePost: post(), downvotePost: post(),
  }],
  ['comments', commentsApiSlice, {
    createComment: { postId: 'p1', content: 'new' },
    createReply: { postId: 'p1', parentCommentId: 'parent', content: 'reply' },
    updateComment: { commentId: 'c1', authorId: 'alice', content: 'edit' },
    deleteComment: { commentId: 'c1', authorId: 'alice' },
    upvoteComment: comment(), downvoteComment: comment(),
  }],
]) {
  for (const [mutation, arg] of Object.entries(mutations)) {
    test(`${mutation}: refreshes the author's history and summary, including loaded pages, without unrelated profiles`, async () => {
      setup();
      const requests = [];
      globalThis.fetch = async request => {
        const url = new URL(request.url);
        assert.equal(url.origin, 'https://synthetic.invalid');
        requests.push(`${request.method} ${url.pathname}${url.search}`);
        if (request.method !== 'GET') {
          return request.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json(kind === 'posts' ? post() : comment());
        }
        if (url.pathname.endsWith('/paged')) {
          const page = Number(url.searchParams.get('page'));
          const data = kind === 'posts' ? post(url.pathname.includes('/bob/') ? 'bob-post' : 'p1') : { ...comment(), postId: url.pathname.includes('/bob/') ? 'bob-discussion' : 'other-authors-post' };
          return Response.json(paged([data], page, page === 1));
        }
        return Response.json({ id: url.pathname.split('/').at(-1), postCount: 501, commentCount: 501, postsUpvotes: 1000, postsDownvotes: 5 });
      };
      const endpoint = kind === 'posts' ? api.endpoints.getProfilePostsPaged : api.endpoints.getProfileCommentsPaged;
      const args = { profileId: 'alice' };
      await store.dispatch(endpoint.initiate(args));
      await store.dispatch(endpoint.initiate(args, { direction: 'forward' }));
      await store.dispatch(endpoint.initiate({ profileId: 'bob' }));
      await store.dispatch(profilesApiSlice.endpoints.getProfileById.initiate('alice'));
      await store.dispatch(profilesApiSlice.endpoints.getProfileById.initiate('bob'));
      requests.length = 0;
      await store.dispatch(api.endpoints[mutation].initiate(arg)).unwrap();
      await finishRefetches();
      assert.equal(requests.filter(r => r.startsWith('GET ') && r.includes(`/alice/${kind}/paged`)).length, 2);
      assert.ok(requests.includes('GET /api/profiles/alice'));
      assert.equal(requests.some(r => r.includes('/bob')), false);
      assert.equal(endpoint.select(args)(store.getState()).data.pages.length, 2);
    });
  }
}

const { ProfileHistoryList } = await import('../src/views/components/common/profile/ProfileHistoryList.tsx');
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
function queryState(overrides = {}) {
  return { currentData: { pages: [paged([post()])] }, isFetching: false, isError: false, isFetchNextPageError: false, hasNextPage: true, fetchNextPage() {}, refetch() {}, ...overrides };
}
function panel(query) {
  return ProfileHistoryList({ query, emptyMessage: 'No history yet.', renderItem: item => createElement('p', { key: item.id }, item.title) });
}
function elements(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...[tree.props?.children].flat(Infinity).flatMap(elements)];
}
test('history controls: loading/disabled, retry routing, retained rows, empty and final states', () => {
  let next = 0, refetch = 0;
  const query = queryState({ isError: true, isFetchNextPageError: true, fetchNextPage() { next++; }, refetch() { refetch++; } });
  let tree = panel(query);
  assert.match(renderToStaticMarkup(tree), /p1/);
  elements(tree).find(el => el.props?.children === 'Retry').props.onClick();
  assert.equal(next, 1);
  assert.equal(refetch, 0);
  query.isFetchNextPageError = false;
  tree = panel(query);
  elements(tree).find(el => el.props?.children === 'Retry').props.onClick();
  assert.equal(refetch, 1);
  assert.match(renderToStaticMarkup(panel(queryState({ isFetching: true }))), /disabled=""/);
  assert.match(renderToStaticMarkup(panel(queryState({ currentData: undefined, isFetching: true }))), /Loading history/);
  assert.match(renderToStaticMarkup(panel(queryState({ currentData: { pages: [paged([])] }, hasNextPage: false }))), /No history yet/);
  assert.doesNotMatch(renderToStaticMarkup(panel(queryState({ hasNextPage: false }))), /Load More/);
  assert.doesNotMatch(renderToStaticMarkup(panel(queryState({ currentData: undefined, isError: true, hasNextPage: false }))), /No history yet/);
});

const { Provider } = await import('react-redux');
const { MemoryRouter, Routes, Route } = await import('react-router-dom');
const { default: MyProfilePage } = await import('../src/views/pages/profile/MyProfilePage.tsx');
const { default: UserProfilePage } = await import('../src/views/pages/profile/UserProfilePage.tsx');
const { default: ProfileCommentCard } = await import('../src/views/components/common/comments/ProfileCommentCard.tsx');
const { default: useIsUserLoggedIn } = await import('../src/hooks/useIsUserLoggedIn.ts');

test('current-user profile refresh keeps the route available after initial loading', async () => {
  setup();
  const profile = { id: 'alice', postCount: 1 };
  const query = profilesApiSlice.endpoints.getCurrentUserProfile;
  let respond;
  globalThis.fetch = () => new Promise(resolve => { respond = resolve; });
  function RouteProbe() {
    const [loggedIn, loading] = useIsUserLoggedIn();
    return createElement('span', null, loading ? 'Initial loader' : loggedIn ? 'Current route' : 'Signed out');
  }
  const markup = () => renderWithStore(createElement(RouteProbe));

  const first = store.dispatch(query.initiate());
  assert.match(markup(), /Initial loader/);
  await new Promise(resolve => setImmediate(resolve));
  respond(Response.json(profile));
  await first.unwrap();
  assert.match(markup(), /Current route/);

  const refresh = store.dispatch(query.initiate(undefined, { forceRefetch: true }));
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.match(markup(), /Current route/);
    assert.doesNotMatch(markup(), /Initial loader/);
  } finally {
    respond(Response.json({ ...profile, postCount: 2 }));
    await refresh.unwrap();
  }
  assert.equal(query.select()(store.getState()).data.postCount, 2);
});
function renderWithStore(element, path = '/profile/alice') {
  return renderToStaticMarkup(createElement(Provider, { store },
    createElement(MemoryRouter, { initialEntries: [path] }, element)));
}
for (const [name, Component, current] of [['MyProfilePage', MyProfilePage, true], ['UserProfilePage', UserProfilePage, false]]) {
  test(`${name}: synthetic store/render integration uses totals with only one loaded post and no comments cache`, async () => {
    setup();
    const requests = [];
    const profile = { id: 'alice', firstName: 'Synthetic', lastName: 'Person', skills: ['TypeScript'], postCount: 501, commentCount: 342, postsUpvotes: 900, postsDownvotes: 100 };
    globalThis.fetch = async request => {
      const url = new URL(request.url);
      assert.equal(url.origin, 'https://synthetic.invalid');
      requests.push(url);
      if (url.pathname.endsWith('/paged')) return Response.json(paged([post('Only loaded post')], 1, true));
      if (url.pathname.endsWith('/skills')) return Response.json(profile.skills);
      return Response.json(profile);
    };
    await store.dispatch(profilesApiSlice.endpoints[current ? 'getCurrentUserProfile' : 'getProfileById'].initiate(current ? undefined : 'alice'));
    if (current) await store.dispatch(profilesApiSlice.endpoints.getCurrentUserSkills.initiate());
    await store.dispatch(postsApiSlice.endpoints.getProfilePostsPaged.initiate({ profileId: 'alice' }));
    const element = current ? createElement(Component) : createElement(Routes, null,
      createElement(Route, { path: '/profile/:userId', element: createElement(Component) }));
    const markup = renderWithStore(element);
    assert.match(markup, /Only loaded post/);
    assert.match(markup, />501</);
    assert.match(markup, />342</);
    if (current) { assert.match(markup, />900</); assert.match(markup, />100</); }
    else assert.match(markup, />\+800<\/div><div[^>]*>Total Votes<\/div>/);
    assert.match(markup, /Load More/);
    assert.equal(commentsApiSlice.endpoints.getProfileCommentsPaged.select({ profileId: 'alice' })(store.getState()).isUninitialized, true);
    assert.equal(requests.some(url => url.pathname.includes('/comments')), false);
  });
}

test('comment card uses server title and handles nullable titles, job discussions and absent discussions', () => {
  setup();
  const render = value => renderWithStore(createElement(ProfileCommentCard, { comment: value }));
  assert.match(render(comment()), /Title supplied by server/);
  const missingTitle = render({ ...comment(), postTitle: null });
  assert.doesNotMatch(missingTitle, /Unknown Post|On Post:/);
  assert.match(missingTitle, /href="\/feed\/other-authors-post"/);
  const job = render({ ...comment(), postId: undefined, postTitle: null, jobPostingId: 'job1' });
  assert.match(job, /href="\/job\/job1"/);
  assert.doesNotMatch(job, /feed\/undefined/);
  assert.doesNotMatch(render({ ...comment(), postId: undefined }), /View Discussion/);
});

test('post edits and soft deletion refresh titles in other authors’ loaded comment histories', async () => {
  setup();
  let title = 'Original title';
  const requests = [];
  globalThis.fetch = async request => {
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://synthetic.invalid');
    requests.push(`${request.method} ${url.pathname}`);
    if (request.method === 'PATCH') { title = 'Edited title'; return Response.json(post()); }
    if (request.method === 'DELETE') { title = null; return new Response(null, { status: 204 }); }
    if (url.pathname.endsWith('/comments/paged')) return Response.json(paged([{ ...comment(), postId: 'p1', postTitle: title, authorId: 'bob' }]));
    return Response.json({ id: url.pathname.split('/').at(-1), postCount: 0, commentCount: 1 });
  };
  const args = { profileId: 'bob' };
  await store.dispatch(commentsApiSlice.endpoints.getProfileCommentsPaged.initiate(args));
  await store.dispatch(profilesApiSlice.endpoints.getProfileById.initiate('bob'));
  await store.dispatch(profilesApiSlice.endpoints.getProfileById.initiate('unrelated'));
  requests.length = 0;
  await store.dispatch(postsApiSlice.endpoints.updatePost.initiate({ postId: 'p1', title: 'Edited title' })).unwrap();
  await finishRefetches();
  assert.equal(commentsApiSlice.endpoints.getProfileCommentsPaged.select(args)(store.getState()).data.pages[0].data[0].postTitle, 'Edited title');
  requests.length = 0;
  const deleted = await store.dispatch(postsApiSlice.endpoints.deletePost.initiate({ postId: 'p1', authorId: 'alice' })).unwrap();
  assert.equal(deleted, null);
  await finishRefetches();
  assert.equal(commentsApiSlice.endpoints.getProfileCommentsPaged.select(args)(store.getState()).data.pages[0].data[0].postTitle, null);
  assert.equal(requests.includes('GET /api/profiles/bob'), false);
  assert.equal(requests.some(r => r.includes('unrelated')), false);
});

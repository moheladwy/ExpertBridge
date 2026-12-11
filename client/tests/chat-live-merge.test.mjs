import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { configureStore } from '@reduxjs/toolkit';
import { apiSlice } from '../src/features/api/apiSlice.ts';
import { epochMicros, messagingApiSlice } from '../src/features/messages/messagesSlice.ts';
import { hubs, MESSAGING_HUB } from './support/signalr-double.mjs';
import { waitFor } from './support/wait-for.mjs';

const CHAT = 'chat-1';
const endpoint = messagingApiSlice.endpoints.getMessagesByChatId;

let store;
const originalFetch = globalThis.fetch;
afterEach(() => {
  // Resetting ends every chat lifecycle, which also clears an armed 3 s readiness fallback.
  store?.dispatch(apiSlice.util.resetApiState());
  globalThis.fetch = originalFetch;
  hubs.reset();
  mock.timers.reset();
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const flush = async () => { await tick(); await tick(); await tick(); };
const deferred = () => Promise.withResolvers();

// Live frames and POST responses carry 7 fractional digits; history (PostgreSQL) carries 6, truncated.
const at = (second, fraction) => `2026-01-01T00:00:${String(second).padStart(2, '0')}.${fraction}Z`;
const live = (content, second, { id, fraction = '1234567', chatId = CHAT } = {}) => ({ ...(id ? { id } : {}),
  senderId: 'profile-2', receiverId: 'profile-1', chatId, content, isConfirmationMessage: false, createdAt: at(second, fraction) });
const hist = (content, second, { id, fraction = '123456' } = {}) => ({ ...(id ? { id } : {}),
  senderId: 'profile-2', chatId: CHAT, content, isConfirmationMessage: false, createdAt: at(second, fraction) });

/**
 * `get(n)` answers the n-th history GET (1-based) with a Response, a promise of one, or a JSON body.
 * `post` answers a send. Records every GET and every `messages/newMessageReceived` action.
 */
function setup({ get = () => [], post } = {}) {
  const actions = [];
  const recorder = () => (next) => (action) => {
    if (action.type === 'messages/newMessageReceived') actions.push(action.payload);
    return next(action);
  };
  store = configureStore({ reducer: { api: apiSlice.reducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(apiSlice.middleware, recorder) });
  const gets = [];
  globalThis.fetch = async (request) => {
    if (request.method === 'POST') return post(request);
    gets.push(new URL(request.url).search);
    const answer = await get(gets.length, request);
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return { actions, gets };
}

/** Holds every history GET until the test releases it by number (1-based). */
function heldGets() {
  const held = [];
  return {
    get: (n) => { held[n - 1] ??= deferred(); return held[n - 1].promise; },
    release: (n, body) => { held[n - 1] ??= deferred(); held[n - 1].resolve(body instanceof Response ? body : Response.json(body)); },
  };
}

const rows = () => endpoint.select(CHAT)(store.getState()).data;
const contents = () => rows()?.map(({ content }) => content);
const open = () => store.dispatch(endpoint.initiate(CHAT));
const emit = (frame) => hubs.emit(MESSAGING_HUB, 'ReceiveMessage', frame);
const ready = () => hubs.emit(MESSAGING_HUB, 'MessagingReady');

// ---------- identity and merging ----------

test('C1 a frame that arrives while history is pending, and is absent from it, is shown once in order', async () => {
  const server = heldGets();
  setup({ get: server.get });
  const query = open();
  await flush();
  emit(live('live', 1));
  server.release(1, [hist('h1', 0)]);
  await query;
  await flush();
  assert.deepEqual(contents(), ['h1', 'live']);
});

test('C2 a frame that arrives during a refetch whose response lacks it is kept', async () => {
  const server = heldGets();
  setup({ get: server.get });
  const query = open();
  server.release(1, [hist('h1', 0)]);
  await query;
  const refetch = query.refetch();
  await flush();
  emit(live('live', 1));
  server.release(2, [hist('h1', 0)]);
  await refetch;
  await flush();
  assert.deepEqual(contents(), ['h1', 'live']);
});

test('C3 new server: a frame for a message already in history (same id, 7 vs 6 digits) is shown once', async () => {
  setup({ get: () => [hist('h1', 0, { id: 'm1' })] });
  await open();
  await flush();
  emit(live('h1', 0, { id: 'm1' }));
  assert.equal(rows().length, 1);
});

test('C4 mixed versions in both orders collapse to one row that keeps the id', async () => {
  // (a) legacy history, then an id-bearing frame: the cached row is upgraded.
  setup({ get: () => [hist('h1', 0)] });
  await open();
  await flush();
  emit(live('h1', 0, { id: 'm1' }));
  assert.deepEqual(rows().map(({ id, content }) => [id, content]), [['m1', 'h1']]);
  store.dispatch(apiSlice.util.resetApiState());
  hubs.reset();
  // (b) id history, then a legacy frame for the same message.
  setup({ get: () => [hist('h1', 0, { id: 'm1' })] });
  await open();
  await flush();
  emit(live('h1', 0));
  assert.deepEqual(rows().map(({ id, content }) => [id, content]), [['m1', 'h1']]);
});

test('C5 duplicate frames give one row and one newMessageReceived', async () => {
  // (a) same id twice
  let recorded = setup({ get: () => [] });
  await open();
  await flush();
  emit(live('a', 1, { id: 'm1' }));
  emit(live('a', 1, { id: 'm1' }));
  assert.equal(rows().length, 1);
  assert.equal(recorded.actions.length, 1, '(a) one action for one message');
  store.dispatch(apiSlice.util.resetApiState());
  hubs.reset();
  // (b) legacy frame twice
  recorded = setup({ get: () => [] });
  await open();
  await flush();
  emit(live('b', 1));
  emit(live('b', 1));
  assert.equal(rows().length, 1);
  assert.equal(recorded.actions.length, 1, '(b) one action for one message');
  store.dispatch(apiSlice.util.resetApiState());
  hubs.reset();
  // (c) history loaded first; a legacy frame, then its id-bearing copy
  for (const [label, frames] of [
    ['(c) legacy then id', [live('c', 1), live('c', 1, { id: 'm1' })]],
    ['(d) id then legacy', [live('c', 1, { id: 'm1' }), live('c', 1)]],
  ]) {
    recorded = setup({ get: () => [hist('old', 0)] });
    await open();
    await flush();
    for (const frame of frames) assert.doesNotThrow(() => emit(frame), label);
    const matching = rows().filter(({ content }) => content === 'c');
    assert.equal(matching.length, 1, `${label} one row`);
    assert.equal(matching[0].id, 'm1', `${label} the row keeps the id`);
    assert.equal(recorded.actions.length, 1, `${label} one action`);
    assert.equal(Object.isFrozen(frames[0]), false, `${label} caller-owned frames are never frozen`);
    store.dispatch(apiSlice.util.resetApiState());
    hubs.reset();
  }
});

test('C6 the same id with different tuples is one row', async () => {
  setup({ get: () => [hist('h1', 0, { id: 'm1' })] });
  await open();
  await flush();
  emit({ ...live('h1', 0, { id: 'm1' }), createdAt: '2026-01-01T00:01:00.1234567Z' });
  assert.equal(rows().length, 1);
});

test('C7 distinct ids with identical tuples are two rows', async () => {
  setup({ get: () => [hist('same', 0, { id: 'm1' })] });
  await open();
  await flush();
  emit(live('same', 0, { id: 'm2', fraction: '123456' }));
  assert.deepEqual(rows().map(({ id }) => id), ['m1', 'm2']);
});

test('C8 legacy: identical tuples collapse into one row (documented)', async () => {
  setup({ get: () => [hist('same', 0, { fraction: '123456' })] });
  await open();
  await flush();
  emit(live('same', 0, { fraction: '123456' }));
  assert.equal(rows().length, 1);
});

test('C8b legacy: rows that differ below one millisecond stay two rows', async () => {
  setup({ get: () => [hist('same', 0, { fraction: '123001' })] });
  await open();
  await flush();
  emit(live('same', 0, { fraction: '123999' }));
  assert.equal(rows().length, 2);
});

test('epochMicros parses every accepted timestamp shape and leaves anything else unchanged', () => {
  const second = Date.parse('2026-01-01T00:00:00Z') * 1000;
  for (const [input, expected] of [
    ['2026-01-01T00:00:00.1234567Z', second + 123456], // .NET ticks: the 7th digit is truncated
    ['2026-01-01T00:00:00.123456Z', second + 123456], // PostgreSQL microseconds
    ['2026-01-01T00:00:00.1Z', second + 100000],
    ['2026-01-01T00:00:00Z', second],
    ['2026-01-01T00:00:00', second], // no zone: UTC
    ['2026-01-01T00:00:00.5', second + 500000],
    ['2026-01-01T02:00:00.000001+02:00', second + 1],
    ['2025-12-31T18:30:00-05:30', second],
  ]) assert.equal(epochMicros(input), expected, input);

  for (const input of [
    '2026-01-01T00:00:00.12345678Z', // more than 7 fractional digits
    '2026-01-01T00:00:00.Z', // a dot without digits
    '2026-01-01T00:00:00.',
    '2026-01-01T00:00:00z', // lower-case zone
    '2026-01-01T00:00:00+2:00', // malformed offset
    '2026-01-01T00:00:00+02:000',
    '2026-01-01T00:00:00Z ', // trailing text
    ' 2026-01-01T00:00:00Z', // leading text
    '2026-01-01 00:00:00Z', // no T
    '2026-1-01T00:00:00Z',
    '٢٠٢٦-01-01T00:00:00Z', // non-ASCII digits
    '2026-13-01T00:00:00Z', // the right shape, but not a date
    '',
  ]) assert.equal(epochMicros(input), input, JSON.stringify(input));
});

test('epochMicros rejects a very long fraction in linear time', () => {
  const input = `2026-01-01T00:00:00.${'1'.repeat(1_000_000)}!`;
  const started = performance.now();
  assert.equal(epochMicros(input), input);
  assert.ok(performance.now() - started < 1000);
});

test('C17 a frame for another chat is ignored', async () => {
  const recorded = setup({ get: () => [hist('h1', 0)] });
  await open();
  await flush();
  emit(live('elsewhere', 1, { chatId: 'chat-2' }));
  assert.deepEqual(contents(), ['h1']);
  assert.equal(recorded.actions.length, 0);
});

// ---------- readiness and catch-up ----------

test('C9 MessagingReady after a reconnect sends exactly one forced GET and merges its extra row', async () => {
  const { gets } = setup({ get: (n) => (n === 1 ? [hist('h1', 0)] : [hist('h1', 0), hist('h2', 2)]) });
  await open();
  await flush();
  hubs.fireReconnecting(MESSAGING_HUB);
  hubs.fireReconnected(MESSAGING_HUB);
  ready();
  await flush();
  await flush();
  assert.equal(gets.length, 2);
  assert.deepEqual(contents(), ['h1', 'h2']);
});

test('C9b old server: a reconnect without MessagingReady catches up at 3000 ms, not before', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { gets } = setup({ get: () => [hist('h1', 0)] });
  await open();
  await flush();
  hubs.fireReconnecting(MESSAGING_HUB);
  hubs.fireReconnected(MESSAGING_HUB);
  mock.timers.tick(2999);
  await flush();
  assert.equal(gets.length, 1);
  mock.timers.tick(1);
  await flush();
  assert.equal(gets.length, 2);
});

test('C9c MessagingReady before the onreconnected callback gives one GET and no fallback GET', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { gets } = setup({ get: () => [hist('h1', 0)] });
  await open();
  await flush();
  hubs.fireReconnecting(MESSAGING_HUB);
  ready();
  hubs.fireReconnected(MESSAGING_HUB);
  await flush();
  assert.equal(gets.length, 2);
  mock.timers.tick(3000);
  await flush();
  assert.equal(gets.length, 2);
});

test('C10a a second readiness while the catch-up GET is held gives exactly one more GET', async () => {
  const server = heldGets();
  const { gets } = setup({ get: server.get });
  const query = open();
  server.release(1, [hist('h1', 0)]);
  await query;
  ready();
  await flush();
  assert.equal(gets.length, 2);
  ready();
  await flush();
  assert.equal(gets.length, 2, 'the second trigger waits for the read in flight');
  server.release(2, [hist('h1', 0)]);
  await flush();
  assert.equal(gets.length, 3);
  server.release(3, [hist('h1', 0), hist('h2', 2)]);
  await flush();
  await flush();
  assert.equal(gets.length, 3);
  assert.deepEqual(contents(), ['h1', 'h2']);
});

test('C10b a component refetch between waits is waited out, then exactly one trailing fresh GET', async () => {
  const server = heldGets();
  const { gets } = setup({ get: server.get });
  const query = open();
  await flush();
  ready();
  let componentRefetch;
  query.then(() => { componentRefetch = query.refetch(); ready(); });
  server.release(1, [hist('h1', 0)]);
  await flush();
  assert.equal(gets.length, 2, 'the component refetch is GET #2');
  server.release(2, [hist('h1', 0)]);
  await componentRefetch;
  await flush();
  assert.equal(gets.length, 3, 'one trailing fresh GET after #2 settled');
  server.release(3, [hist('h1', 0), hist('h2', 2)]);
  await flush();
  await flush();
  assert.equal(gets.length, 3);
  assert.deepEqual(contents(), ['h1', 'h2']);
});

test('C11 first connect: MessagingReady after the initial GET gives one catch-up GET', async () => {
  const { gets } = setup({ get: (n) => (n === 1 ? [hist('h1', 0)] : [hist('h1', 0), hist('gap', 1)]) });
  await open();
  await flush();
  assert.equal(gets.length, 1);
  ready();
  await flush();
  await flush();
  assert.equal(gets.length, 2);
  assert.deepEqual(contents(), ['h1', 'gap']);
});

test('C11 first connect without MessagingReady catches up at 3000 ms', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { gets } = setup({ get: () => [hist('h1', 0)] });
  await open();
  await flush();
  mock.timers.tick(2999);
  await flush();
  assert.equal(gets.length, 1);
  mock.timers.tick(1);
  await flush();
  assert.equal(gets.length, 2);
});

test('C12 removal while history is pending stops the hub once and ignores later frames', async () => {
  const server = heldGets();
  setup({ get: server.get });
  open();
  await flush();
  const connection = hubs.latest(MESSAGING_HUB);
  store.dispatch(apiSlice.util.resetApiState());
  await flush();
  assert.equal(connection.stops, 1);
  assert.doesNotThrow(() => connection.emit('ReceiveMessage', live('late', 1)));
  assert.doesNotThrow(() => connection.emit('MessagingReady'));
  server.release(1, [hist('h1', 0)]);
  await flush();
  assert.equal(endpoint.select(CHAT)(store.getState()).status, 'uninitialized');
});

test('C12b reset while the catch-up waits on the running GET sends nothing more', async () => {
  const server = heldGets();
  const { gets } = setup({ get: server.get });
  open();
  await flush();
  ready();
  await flush();
  store.dispatch(apiSlice.util.resetApiState());
  server.release(1, [hist('h1', 0)]);
  await flush();
  await flush();
  assert.equal(hubs.to(MESSAGING_HUB).length, 1);
  assert.equal(gets.length, 1);
  assert.equal(endpoint.select(CHAT)(store.getState()).status, 'uninitialized');
});

for (const order of ['old first', 'replacement first']) {
  test(`C12c a replacement entry is never read by the old lifecycle (${order})`, async () => {
    const server = heldGets();
    const { gets } = setup({ get: server.get });
    const first = open();
    await flush();
    ready();
    await flush();
    const oldHub = hubs.latest(MESSAGING_HUB);
    first.unsubscribe();
    store.dispatch(apiSlice.internalActions.removeQueryResult({ queryCacheKey: first.queryCacheKey }));
    await flush();
    assert.equal(oldHub.stops, 1);
    const replacement = open();
    await flush();
    assert.equal(hubs.to(MESSAGING_HUB).length, 2);
    if (order === 'old first') {
      server.release(1, [hist('h0', 0)]);
      await flush();
      server.release(2, [hist('h5', 5)]);
    } else {
      server.release(2, [hist('h5', 5)]);
      await flush();
      server.release(1, [hist('h0', 0)]);
    }
    await replacement;
    await flush();
    await flush();
    assert.equal(gets.length, 2);
    assert.deepEqual(contents(), ['h5']);
  });

  test(`C12c a new MessagingReady during the replacement's history gives one fresh read after it (${order})`, async () => {
    const server = heldGets();
    const { gets } = setup({ get: server.get });
    const first = open();
    await flush();
    ready();
    await flush();
    first.unsubscribe();
    store.dispatch(apiSlice.internalActions.removeQueryResult({ queryCacheKey: first.queryCacheKey }));
    await flush();
    const replacement = open();
    await flush();
    hubs.latest(MESSAGING_HUB).emit('MessagingReady');
    await flush();
    if (order === 'old first') {
      server.release(1, [hist('h0', 0)]);
      await flush();
      assert.equal(gets.length, 2, 'the old lifecycle issues no read');
      server.release(2, [hist('h5', 5)]);
    } else {
      server.release(2, [hist('h5', 5)]);
      await flush();
      server.release(1, [hist('h0', 0)]);
    }
    await replacement;
    await flush();
    await flush();
    assert.equal(gets.length, 3, 'exactly one fresh read after the replacement history settled');
    server.release(3, [hist('h5', 5), hist('h6', 6)]);
    await flush();
    await flush();
    assert.equal(gets.length, 3);
    assert.deepEqual(contents(), ['h5', 'h6']);
  });
}

test('C13 removal while start is pending stops before start resolves, with no catch-up', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const started = deferred();
  hubs.configure(MESSAGING_HUB, { onStart: () => started.promise });
  const { gets } = setup({ get: () => [hist('h1', 0)] });
  await open();
  await flush();
  const connection = hubs.latest(MESSAGING_HUB);
  store.dispatch(apiSlice.util.resetApiState());
  await flush();
  assert.equal(connection.stops >= 1, true, 'stop does not wait for start');
  started.resolve();
  await flush();
  mock.timers.tick(3000);
  await flush();
  assert.equal(gets.length, 1);
});

test('C14 frames received while the first load failed are shown after a successful retry', async () => {
  const { gets } = setup({ get: (n) => (n === 1 ? Response.json({}, { status: 500 }) : [hist('h1', 0)]) });
  const query = open();
  await query;
  assert.equal(endpoint.select(CHAT)(store.getState()).isError, true);
  emit(live('live', 1));
  await query.refetch();
  await flush();
  assert.equal(gets.length, 2);
  assert.deepEqual(contents(), ['h1', 'live']);
});

test('C15 a send that succeeds before stale history lands is kept', async () => {
  const server = heldGets();
  setup({ get: server.get, post: async () => Response.json(live('mine', 2, { id: 'm2' })) });
  const query = open();
  await flush();
  await store.dispatch(messagingApiSlice.endpoints.sendMessage.initiate({ chatId: CHAT, content: 'mine' })).unwrap();
  server.release(1, [hist('h1', 0)]);
  await query;
  await flush();
  assert.deepEqual(rows().map(({ id, content }) => [id, content]), [[undefined, 'h1'], ['m2', 'mine']]);
});

// ---------- mounted ChatComponent ----------

async function mountChat(t, props) {
  const { parseHTML } = await import('linkedom');
  const { window } = parseHTML('<html><body><main></main></body></html>');
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const descriptors = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  // linkedom's elements lack both; the component scrolls and focuses on mount.
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLElement.prototype.focus = () => {};
  const { act, createElement: element } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { Provider } = await import('react-redux');
  const { ChatComponent } = await import('../src/views/components/chat/ChatComponent.tsx');
  const mount = window.document.querySelector('main');
  const reactRoot = createRoot(mount);
  const render = (next) => act(async () => reactRoot.render(element(Provider, { store },
    element(ChatComponent, { currentUserId: 'profile-1', otherPartyName: 'Ada', ...next }))));
  t.after(async () => {
    await act(async () => reactRoot.unmount());
    store.dispatch(apiSlice.util.resetApiState());
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  // RTK auto-batches some notifications on a short timer; give React a moment to observe them.
  const settle = () => act(async () => { await flush(); await new Promise((resolve) => setTimeout(resolve, 50)); });
  const text = () => mount.textContent;
  const buttons = () => Array.from(mount.querySelectorAll('button')).map((button) => button.textContent.trim());
  const composer = () => mount.querySelector('input[placeholder="Message Ada..."]') !== null;
  await render(props);
  await settle();
  const until = (condition) => waitFor(act, condition);
  const banner = () => mount.querySelector('[role="status"]');
  return { render, settle, until, text, buttons, composer, banner };
}

const refetchChat = (chatId) => store.dispatch(endpoint.initiate(chatId, { forceRefetch: true, subscribe: false }));

test('C16a switching chats never shows the previous chat, and a failed load offers Retry', { timeout: 10000 }, async (t) => {
  const held = deferred();
  setup({ get: (_n, request) => (new URL(request.url).search.includes('chat-b') ? held.promise
    : [{ ...hist('a1', 0), chatId: 'chat-a' }]) });
  const view = await mountChat(t, { chatId: 'chat-a' });
  await view.until(() => /a1/.test(view.text()));
  assert.match(view.text(), /a1/);
  await view.render({ chatId: 'chat-b' });
  await view.settle();
  await view.until(() => !/a1/.test(view.text()));
  assert.doesNotMatch(view.text(), /a1/, 'chat A is not shown while chat B loads');
  held.resolve(Response.json({}, { status: 500 }));
  await view.settle();
  await view.until(() => /Failed to load messages/.test(view.text()));
  assert.match(view.text(), /Failed to load messages/);
  assert.equal(view.buttons().includes('Retry'), true);
});

test('C16b a failed refresh keeps the loaded chat and composer and shows a banner with Retry', { timeout: 10000 }, async (t) => {
  setup({ get: (n) => (n === 1 ? [hist('h1', 0)] : Response.json({}, { status: 500 })) });
  const view = await mountChat(t, { chatId: CHAT });
  await refetchChat(CHAT);
  await view.settle();
  await view.until(() => /Couldn't refresh messages/.test(view.text()));
  assert.match(view.text(), /h1/);
  assert.equal(view.composer(), true);
  assert.match(view.text(), /Couldn't refresh messages/);
  assert.doesNotMatch(view.text(), /Failed to load messages/);
  assert.equal(view.buttons().includes('Retry'), true);
  // Theme-backed error colours (CSS variables), as in ProfileCommentCard, not fixed palette shades.
  const classes = view.banner().getAttribute('class').split(/\s+/);
  for (const token of ['bg-destructive/10', 'text-destructive', 'border-destructive/20'])
    assert.ok(classes.includes(token), `banner uses ${token}`);
  assert.deepEqual(classes.filter((name) => /-(red|rose)-\d+$/.test(name)), [], 'no fixed red shades');
});

test('C16c an empty loaded chat whose refresh fails shows the banner, not the fatal panel', { timeout: 10000 }, async (t) => {
  setup({ get: (n) => (n === 1 ? [] : Response.json({}, { status: 500 })) });
  const view = await mountChat(t, { chatId: CHAT });
  await refetchChat(CHAT);
  await view.settle();
  await view.until(() => /Couldn't refresh messages/.test(view.text()));
  assert.match(view.text(), /Couldn't refresh messages/);
  assert.doesNotMatch(view.text(), /Failed to load messages/);
  assert.equal(view.composer(), true);
});

test('C16d a refresh that ends 404 shows the fatal panel', { timeout: 10000 }, async (t) => {
  setup({ get: (n) => (n === 1 ? [hist('h1', 0)] : Response.json({}, { status: 404 })) });
  const view = await mountChat(t, { chatId: CHAT });
  await refetchChat(CHAT);
  await view.settle();
  await view.until(() => /Failed to load messages/.test(view.text()));
  assert.match(view.text(), /Failed to load messages/);
});

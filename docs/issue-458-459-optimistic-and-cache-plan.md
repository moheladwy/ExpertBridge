# Plan: #458 optimistic rollback + #459 remaining cache gaps (one PR)

Base: `main` at `6916114e`. Branch: `fix/458-459-optimistic-and-cache`. Revision 4, after review round 3.

**Stack**
- Client: React 19 + RTK Query **2.11.2** (`client/`). RTK source is `client/node_modules/@reduxjs/toolkit/dist/query/rtk-query.modern.mjs`, cited as `rtk:<line>`. SignalR JS 8.0.17 is cited as `HubConnection.js:<line>` (`node_modules/@microsoft/signalr/dist/esm/`).
- Server: ASP.NET Core .NET 10 (`server/`).

**Client tests**
- `node --test` via `npm run test:client` (`client/tests/*.test.mjs`).
- Loader `tests/register.mjs`; SignalR double `tests/support/signalr-double.mjs`.
- Tests use the real slices with a stubbed `globalThis.fetch` (store setup: `tests/review-regressions.test.mjs:10-21`).
- Mounted-component tests use linkedom (`tests/job-application-rejection.test.mjs:79-108`).
- Baseline: 85 pass / 0 fail.

**Scratch probes (historical review evidence, not in the repo).** During plan review every RTK/SignalR claim below was checked with a throwaway probe under `~/.hermes/cache/scratch/eb458/` on the reviewer's machine. A checkout does not contain them and they are not meant to be run; the list is kept as a record of what was checked. The tracked tests that now cover each case are mapped after the list; run them with `npm run test:client` from `client/`.
- `p1-design.mjs`:
  - P1: queryFn chains serialize same-key requests.
  - P2: `transformResponse` is not applied to `queryFn` results.
  - P3: dispatch identity.
  - P4/P7: multi-page writes and cached args.
  - P5: reset aborts in-flight and queued requests.
  - P6: a forced refetch while a request is pending joins it.
- `p2-red.mjs`: RED checks for the A race fixtures.
- `p3-gpt-round2.mjs` (GPT):
  - a catch-up after reset recreates the entry;
  - a late trigger joins a read that was already sent;
  - 7→0 from an old GET;
  - millisecond identity collisions;
  - delayed invalidation.
- `p4-round2.mjs`:
  - (a) RED status of the opposite-direction, 7→0, partial-edit and transform fixtures;
  - (b) a read's `onQueryStarted` fires for invalidation refetches, forced reads and infinite pages;
  - (c) session-sentinel semantics;
  - (d) `mock.timers` with an RTK store.
- `p5-refetch-generation.mjs`: a candidate `refetchAfterPending` run against GPT's N1 scenarios.
- `p6-gpt-round3.mjs` (GPT) reproduces, against the round-2 shapes:
  - a replaced entry being overwritten (`GETs: 3`, replacement `5 → 11`);
  - a refetch between waits being joined (`trailingReadForLateCall: false`);
  - an infinite append carrying the optimistic `1` back after rollback;
  - a frozen shared frame (`Cannot add property id`).
- `p7-round3-candidates.mjs` runs the round-3 candidate shapes used below:
  - **N1 replacement:** `GETs: 2`, the old catch-up returns `undefined`, the replacement keeps `5`.
    - Control (same lifecycle): `GETs: 2`, result `7`.
    - Called with `store.dispatch` instead of the lifecycle `dispatch`: `undefined` (registry miss).
  - **N5:** `GETsAfterOldResolved: 2`, `GETs: 3`, `trailingReadForLateCall: true`.
  - **R3-1 inner finally:** `reads: 2`; the late trigger resolves with read #2.
  - **N6:**
    - (i) append while active, then fail: `carriedIdentity: [true, false]`, after fail `[0]`;
    - (ii) append straddling the failure: `[0]`;
    - (iii) duplicates: during `[1, 1]`, after fail `[0, 4]`.
  - **N7:** both orders give no error, 1 row with `id: 'm1'`, 1 action, and the frame isn't frozen.
- `p8-round3-red.mjs` gives the RED status of the round-3 fixtures on current code:
  - N6 (i) `[0]` (guard);
  - N6 (ii) `[1]` (RED);
  - N6 (iii) during `[1, 4]` (RED), after fail `[0, 4]` (guard);
  - C5(c) legacy→id: 1 row with `id: undefined` and 2 actions; id→legacy: 2 actions (both RED).
- Reviewer probes: `e1`-`e7`, `eb458-review-probe.mjs`, `r2-probe.mjs`, `r3-finally-race.mjs` (Opus R3-1).
- Round 4: `p9-gpt-round4.mjs`, `p10-gpt-round4-rollback.mjs` (GPT N6/N8), `p11-round4-candidates.mjs`, `r4-probe.mjs` (Opus R4-1/R4-2).

**Where each probed case is tested now** (files under `client/tests/`):

| Probed case | Tracked tests | File |
|---|---|---|
| P1 same-key serialization; P2 `queryFn` skips `transformResponse` | A1; A6 | `optimistic-rollback.test.mjs` |
| P3 lifecycle `dispatch` identity, per-store registries | A19, CR2 | `optimistic-rollback.test.mjs` |
| P4/P7 multi-page and cached-arg writes | A15, A16 | `optimistic-rollback.test.mjs` |
| P5 reset aborts in-flight and queued requests; session sentinel (p4c) | A18, A27 | `optimistic-rollback.test.mjs` |
| P6 a forced refetch joins a pending read; N5 re-wait; R3-1 trailing read | A24, C10a, C10b | `optimistic-rollback.test.mjs`, `chat-live-merge.test.mjs` |
| p2 / p4a race, opposite-direction, 7→0, partial-edit and transform fixtures | A2–A11, A2b, A20, A23 | `optimistic-rollback.test.mjs` |
| p4b `onQueryStarted` on refetches, forced reads and infinite pages | A13, A17, A26 | `optimistic-rollback.test.mjs` |
| p4d `mock.timers` with an RTK store | C9b, C11 (fallback) | `chat-live-merge.test.mjs` |
| p3 catch-up after reset; N1 replaced entry; N8 replacement read | C12, C12b, C12c (all four) | `chat-live-merge.test.mjs` |
| p3 millisecond identity; N7 frozen frame | C3–C8b; C5 (c)/(d) | `chat-live-merge.test.mjs` |
| p3 delayed invalidation | B1-8 | `job-posting-delete.test.mjs` |
| N6 carried infinite pages (p6/p7/p8, p9/p10) | A26 (i)–(v) | `optimistic-rollback.test.mjs` |
| R4-1 guard order (r4-probe) | R4-1 | `optimistic-rollback.test.mjs` |

## Principles
- **Strict TDD.** Write each test against the real slice or component first, and watch it fail on the assertion named in the test list (genuine RED). Then make the smallest fix (GREEN). Tests marked *guard* pass today; they pin behaviour the change must keep.
- **RED is an assertion failure,** never a failed import or a hang.
  - Never `await` a request that only the new code sends. Call `flush()` (three `setImmediate` turns) and assert on the recorded calls.
  - Create new modules as stubs before their tests.
- **Error fixtures use 500, 400 or 404.** `baseQueryWithRetry` retries every other status with backoff (`client/src/features/api/apiSlice.ts:34-41`).
- **No behaviour change beyond the issues.** Keep URLs, tags and component APIs. The exceptions, each listed in its section:
  - removing the offer-detail endpoint (B2);
  - `updateJobPosting` invalidating on success only (A);
  - the `JobApplicationsPage` error check (B1);
  - the `currentData` chat banner and the `MessagingReady` event (B3).
- **Shared helpers, not per-mutation patches:** `client/src/features/api/session.ts`, `refetchAfterPending.ts` and `optimisticEntity.ts`.
  - **Import topology (Opus R3-2):** the helpers import **only** `apiSlice`. They reach endpoints by name through `apiSlice.endpoints[name]`, `apiSlice.util.updateQueryData(name, …)`, `apiSlice.util.getRunningQueryThunk(name, …)` and `apiSlice.util.selectCachedArgsForQuery` (the same runtime object after injection; cast for TS).
  - The slices pass their transforms in. Importing a slice from a helper would create an ESM cycle and throw a TDZ `ReferenceError` while `injectEndpoints` evaluates.
  - **All helper registries are keyed by the RTK lifecycle `dispatch`** (P3). Always call the helpers with the lifecycle API object, never with `store.dispatch`, which misses every registry (`p7` N1 control).
- **Server changes are additive only:** a message `Id` on two DTOs, plus the `MessagingReady` hub event. No migration is needed; `Message.Id` already exists (`server/ExpertBridge.Core/Entities/BaseModel.cs:23`).
- **Preserve line endings.**
  - CRLF: `jobPostingsSlice.ts`, `messagesSlice.ts`, `messages/types.ts`, `ChatComponent.tsx`, `JobPostingFromFeedPage.tsx`, `JobPostingFromUrlPage.tsx`, `JobApplicationsPage.tsx`, `Notifications/Models/Message.cs`.
  - Everything else touched is LF (`git ls-files --eol`).

---

## Shared infrastructure (used by A and B3)

### S-1. Session generation: `client/src/features/api/session.ts` (new)

**Problem.** `resetApiState` aborts running requests (`rtk:2227-2233`) and ends every cache lifecycle (`rtk:2367-2370`). It doesn't reach code that has already passed an `await`. In GPT's `p3`, a catch-up that resumed after a reset sent a second GET and recreated the entry (`fulfilled 11`).

**Fix.** A store-level generation that needs no extra middleware:

```ts
const sessionApi = apiSlice.injectEndpoints({ endpoints: (b) => ({
  apiSession: b.query<null, void>({ queryFn: () => ({ data: null }) }),   // never sends HTTP; never unsubscribed
}) });
export const sessionToken = ({ dispatch, getState }: StoreApi): string => {
  const select = sessionApi.endpoints.apiSession.select(undefined);
  if (select(getState()).isUninitialized)
    dispatch(sessionApi.endpoints.apiSession.initiate(undefined,
      { subscriptionOptions: { refetchOnFocus: false, refetchOnReconnect: false } }));   // Opus R3-3: the token must never roll on focus/online
  return select(getState()).requestId!;
};
```

- `p4 (c)` confirms:
  - the token is synchronous;
  - it's stable after the entry fulfils;
  - the entry is `uninitialized` immediately after a reset;
  - the next call returns a different token.
- **Usage rule:** capture `token` before the first `await`. Re-check `sessionToken(api) === token` after **every** `await`, and before every write or `initiate`.
- Sign-out resets twice (`useSignOut.ts:25-26`); both reset this one entry.
- No test inspects `state.api.queries` keys (grep), so the sentinel entry is invisible to the existing tests.
- **Subscription options (Opus R3-3).** They're pinned to `false` explicitly; an explicit `false` beats the API config in the focus/online handler. So enabling `refetchOnFocus` or `refetchOnReconnect` on `createApi` later can't roll the token and silently cancel every group and catch-up. Test A27.

### S-2. `refetchAfterPending(api, endpoint, arg, { lifecycle? })`: `client/src/features/api/refetchAfterPending.ts` (new)

**Why wait first.** A forced `initiate` while that key is pending **joins** the running request (`rtk:1138-1144`, which resolves from the running request at `rtk:620-633`; P6: 1 fetch). Waiting for the running thunk first gives a fresh GET (P6: 2 fetches).

**Entry identity (GPT N1, replacement case).**
- Each chat `onCacheEntryAdded` creates a lifecycle token, `const lifecycle = {}`, and records it in `lifecycles: WeakMap<Dispatch, Map<key, object>>` before its first `await`.
- On `cacheEntryRemoved`, it deletes the record only if the map still holds **this** token.
- Use the token, not `requestId`, which changes on every refetch (`p6`: `newIdAtCatchup: true`).

**The loop.** There is one loop per `(dispatch, endpoint, serialized arg, lifecycle)`. Opus R3-1: cleanup happens in an inner `try/finally`, not an outer `.finally`.

```ts
const token = sessionToken(api);
const live = () => sessionToken(api) === token && (!lifecycle || lifecycles(dispatch).get(key) === lifecycle);
if (!live()) return Promise.resolve(undefined);
let s = slots(dispatch).get(key);
if (!s || s.token !== token || s.lifecycle !== lifecycle) { s = { token, lifecycle, dirty: false, loop: null }; slots(dispatch).set(key, s); }
s.dirty = true;
s.loop ??= (async () => {
  let last;
  try {
    while (s.dirty) {
      for (let running; (running = dispatch(apiSlice.util.getRunningQueryThunk(endpoint, arg))); ) {
        await running;                              // GPT N5: wait again while the same key is pending again
        if (!live()) return undefined;
      }
      if (!live()) return undefined;
      s.dirty = false;                              // cleared only at the real send boundary (synchronous with the initiate)
      last = await dispatch(apiSlice.endpoints[endpoint].initiate(arg, { subscribe: false, forceRefetch: true }));
      if (!live()) return undefined;
    }
    return last;
  } finally { s.loop = null; if (slots(dispatch).get(key) === s) slots(dispatch).delete(key); }
})();
return s.loop;
```

- **`live()` is checked** before the loop starts, after every wait, immediately before the `initiate`, and after the `initiate`. Callers re-check it before any write.
- **Coalescing.** Triggers that arrive **before the read is sent** coalesce. A trigger that arrives after the send sets `dirty`, which causes exactly one trailing fresh read.
- **Refetches between waits.** A same-key read started by anyone else (a component `refetch()`, an invalidation) is waited out, never joined.
- **Each caller gets the loop promise.** It resolves after a read **sent after that caller's trigger**, or to `undefined` if the loop stopped.
- **`p5`** (round-2 shape) verified:
  - reset while waiting → `GETs 1`, entry `uninitialized`, result `undefined`;
  - coalescing → 2 early triggers give 1 GET; 2 triggers after the send give exactly 1 trailing GET.
- **`p7`** (this shape) verified:
  - N1 replacement → `GETs: 2`, old result `undefined`, replacement `5`; a live lifecycle still catches up (`GETs: 2`, result `7`);
  - N5 → `GETs: 3`, trailing read `true`;
  - R3-1 → `reads: 2`.
- **Chat passes `{ lifecycle }`** (B3 step 4). A forced `initiate` on a removed or replaced chat entry would create a new entry or overwrite the replacement, and could run `onCacheEntryAdded` again, opening a second hub (Opus `r2-probe` R2; GPT `p6`).
- **A's reconcile passes no lifecycle.** It's guarded by the session token and the per-key epoch (A design 5).

---

## A. #458: optimistic vote/edit rollback

### Root cause (current code)
- **All nine mutations patch at start and call `patchResult.undo()` on failure:**
  - `jobPostingsSlice.ts:230-235, 306-311, 369-374`;
  - `postsSlice.ts:270-275, 347-352, 400-405`;
  - `commentsSlice.ts:351-356, 466-471, 615-620, 623-629`.
- `undo()` replays the inverse patches captured when *that* request started (`rtk:817-856`), so a late failure rewinds newer state.
- **Votes are computed from the component argument, not from the cache** (`jobPostingsSlice.ts:169-188`, `postsSlice.ts:209-228`, `commentsSlice.ts:253-272`).
- **Success never writes the server response.**
- **Only the first matching row is patched:**
  - feeds use `.find` (`jobPostingsSlice.ts:200`, `postsSlice.ts:240`);
  - comments search top-level rows only (`commentsSlice.ts:282, 303, 322`), so replies are never patched.
- **Comment rollback is partial:**
  - votes undo only by-post and `getComment` (`commentsSlice.ts:354-355, 469-470`);
  - root edits don't undo by-job (`:626-628`);
  - reply edits undo only by-post and `getComment(parent)` (`:618-619`).
- **Search copies are never touched** (`searchSlice.ts:59-68, 78-91`), although they render vote buttons (`SearchPosts.tsx:102` → `PostCard.tsx:236`; `SearchJobPosts.tsx:219` → `JobPostingCard.tsx:131`).
- **`updateJobPosting` also invalidates `{JobPosting,id}` on failure** (`jobPostingsSlice.ts:330`). That refetches the detail and the feed, which provides per-id tags (`:72-75`).
- **Reads overwrite optimistic state.** A fulfilled GET replaces its entry (`rtk:1327-1329`). A GET sent before a PATCH can land after the PATCH response: in `p4`'s 7→0 case, detail shows `0` and feed `1` after the success said 7.
- **Infinite appends carry cached pages.** `fetchNextPage` appends to the cached snapshot taken at request start (`rtk:1001-1011`). An append that straddles a rollback writes the optimistic value back (`p6`, `p8` (ii): `[1]`).
- **A failure doesn't prove the server didn't commit.**
  - The vote services save before the final read (`JobPostingService.cs:753`, `PostService.cs:790,797`, `CommentService.cs:801,808`).
  - `baseQueryWithRetry` retries network errors (`apiSlice.ts:10-48`), and a vote toggle isn't idempotent.

### Design: `client/src/features/api/optimisticEntity.ts` (new)

**1. Serialize per entity and operation.**
- Key: `type GroupKey = \`${"jobPosting"|"post"|"comment"}:${"vote"|"edit"}:${string}\``.
- Each of the nine mutations switches from `query` to `queryFn: serializedQueryFn(keyOf, requestOf, transform)`.

```ts
type BoundBaseQuery = (arg: string | FetchArgs) => ReturnType<typeof baseQueryWithRetry>;   // queryFn's 4th param (.d.mts:61,1766)
const chains = new WeakMap<Dispatch, Map<GroupKey, Promise<unknown>>>();
export const serializedQueryFn = <A, R, T>(keyOf: (a: A) => GroupKey, requestOf: (a: A) => FetchArgs, transform: (r: R) => T) =>
  (arg: A, api: BaseQueryApi, _extra: unknown, baseQuery: BoundBaseQuery) => {
    const byKey = getOrCreate(chains, api.dispatch, () => new Map());
    const key = keyOf(arg);
    const run = async () => {
      if (api.signal.aborted) return { error: { status: "CUSTOM_ERROR", error: "aborted before send" } };
      const r = await baseQuery(requestOf(arg));
      return r.error ? { error: r.error, meta: r.meta } : { data: transform(r.data as R), meta: r.meta };
    };
    const next = (byKey.get(key) ?? Promise.resolve()).then(run, run);
    const tail = next.then(() => undefined, () => undefined);
    byKey.set(key, tail);
    void tail.then(() => { if (byKey.get(key) === tail) byKey.delete(key); });
    return next;
  };
```

- **Probe P1:**
  - `onQueryStarted` fires immediately for queued requests, so the optimistic display is instant;
  - a second same-key PATCH is sent only after the first settles;
  - other keys aren't blocked.
- **Scope of the guarantee.** This client sends same-key requests one at a time, so successful responses arrive in server-apply order.
  - A retried request whose first attempt committed can double-toggle. Its final response still carries the server state, and that state is written.
  - A request that ultimately fails is ambiguous, so it always triggers the reconcile (step 5).
- **Transforms per endpoint, as today.** `queryFn` results skip `transformResponse` (P2).
  - **Votes** pass the existing transformer: `jobPostingResponseTransformer` (`jobPostingsSlice.ts:26-32`), `postResponseTransformer` (`postsSlice.ts:31-37`) or `commentResponseTransformer` (`commentsSlice.ts:18-31`).
  - **Edits** don't transform today and keep the identity: `updateJobPosting` (`jobPostingsSlice.ts:315-331`), `updatePost` (`postsSlice.ts:356-366`) and `updateComment` (`commentsSlice.ts:475-482`).
  - `invalidatesTags` that read `result.author.id` (`postsSlice.ts:207,285,365`) work either way.

**2. Session, epochs, abort semantics.**
- **Registry:** `WeakMap<Dispatch, { groups: Map<GroupKey, Group>, epochs: Map<GroupKey, number>, guards: Guard[], reads: Map<requestId, number>, seq: number }>`.
  - `queryFn`, `onQueryStarted` and `onCacheEntryAdded` share one `dispatch` object, which is not `store.dispatch` (P3, Opus R1). So keying by it isolates stores.
- **Groups carry a session token.** Each group stores the `sessionToken` of its first intent. A group whose token is stale is dead, and is replaced when met.
- **Epochs:** `epochs[key]` increments every time a new group is created for `key`.
- **On a rejected `queryFulfilled`:**
  - `sessionToken(api) !== group.token` means a **reset**: abandon. Drop the intent, make no writes, skip the reconcile. A queued request is never sent (P5: 1 PATCH).
  - Anything else is a **failure**, including a manual `.abort()`. Manual abort is unsupported and unused by these mutations (no `.abort(` in `client/src`); it is handled as a failure: drop the intent and reconcile.

**3. Group state: rebased overlay with per-occurrence preimages.**

```ts
interface Group<F> {
  token: string; epoch: number;
  touched: Set<keyof F>;                          // only grows over the group's lifetime
  confirmed: Partial<F>;                          // group-level server truth for touched fields
  intents: Array<{ requestId: string; intent: Intent }>;
  occ: Map<OccKey, { preimage: Partial<F>; lastWritten: Partial<F> }>;      // one record per row occurrence (GPT N6)
  anySucceeded: boolean; anyFailed: boolean;
}
display = intents.reduce((s, x) => apply(s, x.intent), pick(touched, confirmed))
```

- **`OccKey`** (stable row-occurrence key) = `CopyKey` (endpoint + serialized arg), plus:
  - **Infinite feeds:** `#${JSON.stringify(pageParams[i])}#${rowIndex}`. Using the page param instead of the page index keeps the key stable when a page is prepended.
  - **Other copies:** nothing extra. An id occurs at most once in a detail, a search entity map or a comment list (root or reply).
  - Two `jp1` rows on different feed pages are two occurrences, each with its own preimage (for example 0 and 4).
- **Intent start:**
  1. Create the group if needed (`epochs[key]++`).
  2. Add the intent's fields to `touched`.
  3. For each newly touched field `f`, set `confirmed[f]` once:
     - **votes:** from the clicked argument, only when the group is created;
     - **edits:** from the first located copy that has data, detail first. Edit arguments carry only the changed values (`jobPostingsSlice.ts:317-323`, `postsSlice.ts:358`, `comments/types.ts:65-72`).
  4. Every located row occurrence captures `preimage[f] ??= row[f]` the first time this group touches that occurrence or field. An occurrence first seen later gets its own preimage then, or when a network read loads it (step 4).
  5. Write `display` to every occurrence and update each occurrence's `lastWritten`.
  - A stale clicked argument only skews the pending display; the server response or the reconcile corrects it.
- **`apply`:**
  - **Votes:** the existing toggle rule, moved into the helper once (from `jobPostingsSlice.ts:174-188, 252-265`) and applied to the folded state.
  - **Edits:** overlay the intent's defined fields.
- **Success:** `confirmed = { ...confirmed, ...pick(touched, data) }`, set `anySucceeded`, drop the intent, write `display`. Because `touched` only grows, B's response also refreshes A's earlier field.
- **Failure:** drop the intent, set `anyFailed`, write `display`.
- **`writeCopies(kind, id, values)`:**
  - For every located copy with data: `updateQueryData(endpoint, arg, draft => visit(draft, id, (row, occKey) => Object.assign(row, values)), false)`, then update each visited occurrence's `lastWritten`.
  - `visit` hits every match, including duplicates and `replies[]` (P4).
  - Only `touched` fields are written.
  - Every settle also rewrites the display of every other active group for the same `id`.
- **Drain** (no intents left):
  1. `drainSeq = ++seq`.
  2. If `anySucceeded`: write `pick(touched, confirmed)` to every copy, and install the guard `{ kind, id, values: pick(touched, confirmed), drainSeq }` (step 4).
  3. **Every intent failed:**
     - Restore each occurrence that has a preimage to **its own** preimage, but only if its current touched fields deep-equal its `lastWritten` (compare-and-swap). Occurrences without a preimage, and occurrences changed by others, are left to the reconcile.
     - Then install a **rollback guard** `{ kind, id, drainSeq, occ: snapshot of { preimage, lastWritten } per OccKey }` (step 4). It outlives the group, like the success guard.
  4. Remove the group if the registry still maps `key` to it.
  5. If `anyFailed`, reconcile (step 5).

**4. Located reads re-apply overlays and guards.**
- **Where:** `trackLocatedRead(kind, endpoint)` becomes the `onQueryStarted` of every located read. None has one today (grep). The reads are:
  - `getJobsCursor`, `getJobPosting`, `searchJobPosts`;
  - `getPostsCursor`, `getPost`, `searchPosts`;
  - `getCommentsByPostId`, `getCommentsByJobPostingId`, `getCommentsByUserId`, `getComment`.
- **`p4 (b)`:** a read's `onQueryStarted` fires for:
  - the initial fetch;
  - invalidation refetches;
  - forced `initiate`;
  - infinite first page and `fetchNextPage`;
  - the full-infinite refetch after invalidation (one lifecycle each).

```ts
onQueryStarted: async (arg, api) => {
  const startSeq = ++reg.seq; reg.reads.set(api.requestId, startSeq);
  const carried = new Set(isInfinite ? api.getCacheEntry().data?.pages ?? [] : []);   // snapshot RTK will carry (GPT N6)
  try {
    const { data } = await api.queryFulfilled;
    reapplyActiveOverlays(api, kind, { endpoint, arg }, startSeq, (page) => carried.has(page));
  } catch { /* no change */ } finally { reg.reads.delete(api.requestId); pruneGuards(reg); }
}
```

- **Carried pages.** For `fetchNextPage`/`fetchPreviousPage`, RTK reads the cached `pages` when the request starts and appends the new page to that snapshot (`rtk:1001-1011`). The earlier pages in the fulfilled data are therefore **not** server data: they can be optimistic values that were rolled back meanwhile (`p6`: rollback `0`, after the append `1`).
  - `onQueryStarted` runs on `pending`, before the executor reads state, so its `getCacheEntry().data` is the same snapshot.
  - A fulfilled page is carried iff it is `===` a snapshot page. `p7` (i): `carriedIdentity: [true, false]`.
  - A full refetch (no `direction`) refetches every page, so no page is carried.

- **`reapplyActiveOverlays`**, in order. Guards are applied in installation order, so a later reconcile guard wins.
  1. **Success and reconcile guards.** For each one of the kind with `startSeq < guard.drainSeq`, write `guard.values` into every matching occurrence of this copy, network or carried.
     - A read that **started before the group drained** may carry pre-commit values.
     - The boundary is the drain, not the final send: a read sent after the last PATCH but before its response can still be served pre-commit. Overriding a post-commit read with `confirmed` is a no-op.
  2. **Rollback guards** (all-failed drains) with `startSeq < guard.drainSeq` apply to **carried occurrences only**.
     - If the occurrence's touched fields deep-equal the guard's `lastWritten` for that `OccKey` (the optimistic value the snapshot carried), write that occurrence's preimage. This is the compare-and-swap.
     - Network rows from a pre-drain read are server data and are left as they are.
  3. **Active groups** (same session) with a row in this copy:
     - for **network** occurrences only, set `preimage[f] = row[f]` for each touched `f`, because the latest server read is the right restore point. New network occurrences get a fresh record.
     - A carried occurrence **never** replaces a preimage.
     - Then write `display` into every occurrence of this copy and update `lastWritten`.
- **`pruneGuards`** deletes a guard once no tracked read has `startSeq < drainSeq`.
- **Effect:**
  - An old GET landing between settles, or after the final settle, no longer shows pre-mutation values (`p4`/`p3` 7→0).
  - An infinite append can't resurrect a rolled-back optimistic value, and can't poison a preimage. `p7` N6:
    - (i) after fail `[0]`;
    - (ii) `[0]`;
    - (iii) duplicates restored to `[0, 4]`.
  - The write runs in the same macrotask as the fulfil, before paint. At worst React renders the intermediate state once, unpainted.

**5. Authoritative reconcile** (any failure, same session).

```ts
const epochAtRequest = reg.epochs.get(key);
const res = await refetchAfterPending(api, detailEndpoint, id);
if (sessionToken(api) !== group.token || !res || res.error) return;       // keep the folded/rolled-back state
if (reg.epochs.get(key) !== epochAtRequest) return;                        // a newer group began after the read was requested
writeCopies(kind, id, pick(touched, res.data));
installGuard({ kind, id, values: pick(touched, res.data), drainSeq });
```

- The detail endpoints are `getJobPosting`, `getPost` and `getComment`. All are viewer-relative, and `getComment` covers replies (`JobPostingsController.cs:84-104`, `PostsController.cs:90-110`, `CommentsController.cs:95-107`).
- Two failed groups back to back produce two GETs. The second is sent after its own PATCH settled (S-2's trailing read; Opus N2).

**6. `updateJobPosting.invalidatesTags` runs on success only:** `(r, error, req) => error ? [] : [{ type: "JobPosting", id: req.postingId }]`. Leave every other `invalidatesTags` unchanged (`postsSlice.ts:207,285,365`; `commentsSlice.ts:251,366,481`).

**Migrated mutation shape.** The other eight follow the same pattern; edits pass `(d) => d` as `transform`.

```ts
upvoteJobPosting: builder.mutation<JobPosting, JobPosting>({
  queryFn: serializedQueryFn((p) => `jobPosting:vote:${p.id}`,
    (p) => ({ url: `/jobPostings/${p.id}/upvote`, method: "PATCH" }), jobPostingResponseTransformer),
  onQueryStarted: (posting, api) => runOptimistic(api, jobPostingVote(posting.id, "up", posting)),
}),
```

### Cache inventory

One locator table drives seeding, writes and read tracking. Copies that have no data or no matching row are skipped.

| Entity | Endpoint (file:line) | Arg | Rows visited | Decision |
|---|---|---|---|---|
| Job posting | `getJobsCursor` (`jobPostingsSlice.ts:57-98`) | `undefined` | `pages[].jobPostings[]`, every match | **Patch + track** |
| Job posting | `getJobPosting` (`:100-106`) | id | root, if `id` matches | **Patch + track**; reconcile source |
| Job posting | `searchJobPosts` (`searchSlice.ts:78-91`) | every cached filter arg | `entities[id]` | **Patch + track** (`SearchJobPosts.tsx:219`) |
| Job posting | `getSimilarJobs` / `getSuggestedJobs` (`jobPostingsSlice.ts:108-120`) | id / limit | no vote fields (`jobPostings/types.ts:71-80`) | **Excluded**; titles may lag (accepted) |
| Post | `getPostsCursor` (`postsSlice.ts:82-119`) | `undefined` | `pages[].posts[]`, every match | **Patch + track** |
| Post | `getPost` (`:141-145`) | id | root | **Patch + track**; reconcile source |
| Post | `searchPosts` (`searchSlice.ts:59-68`) | every cached term | `entities[id]` | **Patch + track** (`SearchPosts.tsx:102`) |
| Post | `getProfilePostsPaged` (`postsSlice.ts:69-80`) | `{profileId,…}` | `pages[].data[]` | **Excluded**: display-only. Refreshed by success invalidation (`:207,285,365`) |
| Post | `getPosts` / `getAllPostsByProfileId` (`:129-139, 147-155`) | — | — | **Excluded**: no UI callers |
| Post | `getSimilarPosts` / `getSuggestedPosts` (`:121-126, 157-162`) | id / limit | no vote fields (`posts/types.ts:64-71`) | **Excluded** |
| Comment | `getCommentsByPostId` (`commentsSlice.ts:53-60`) | every cached post id | rows and `row.replies[]` | **Patch + track** |
| Comment | `getCommentsByJobPostingId` (`:62-69`) | every cached job id | rows and `row.replies[]` | **Patch + track** (`JobPostingCommentVoteButtons.tsx:27-28`) |
| Comment | `getCommentsByUserId` (`:71-78`) | profile id | rows and `row.replies[]` | **Patch + track** (no UI caller; mutations already patch it) |
| Comment | `getComment` (`:80-86`) | comment id | root if `id` matches, and `root.replies[]` | **Patch + track**; reconcile source |
| Comment | `getProfileCommentsPaged` (`:39-51`) | `{profileId,…}` | `pages[].data[]` | **Excluded**: display-only. Refreshed by `:251,366,481` |

- Reply voting: `CommentCard.tsx:333-336`, `JobPostingCommentCard.tsx:345-348`.
- Reply editing: `CommentCard.tsx:100`, `JobPostingCommentCard.tsx:108`.
- `replies` is one level deep (`comments/types.ts:20`).

### Tracked fields
- **Votes:** `{upvotes, downvotes, isUpvoted, isDownvoted}`. All four enter `touched` with the first intent.
- **Edits:**
  - job posting `{title, content, budget, area}` (`jobPostingsSlice.ts:341-346`);
  - post `{title, content}` (`postsSlice.ts:376-379`);
  - comment `{content}` (`commentsSlice.ts:494`).
  - `touched` is the **monotonic union** of every intent's defined keys over the group's lifetime.
- Fields of still-pending intents live only in `intents`, and feed `display`.

### Out of scope
- `profilesSlice` `onboardUser`/`updateProfile`: single-flight forms (`Interests.tsx:219`, `UpdateProfile.tsx:451-461`).
- `createX`/`deleteX`.
- Similar/suggested rows.
- Other users' changes inside a guard window. A guard overrides a pre-drain read's touched fields; another user's concurrent vote appears on the next fetch.

### Tests: new `client/tests/optimistic-rollback.test.mjs`

**Harness**
- The `fetch` stub records requests in arrival order.
- PATCHes are queued deferreds, released **in send order**.
- GETs come from a mutable `server` object, or are held behind deferreds when the test must observe state before a read lands.

**Fixtures**
- Postings and posts carry `createdAt`, `lastModified: null` and `author: {id}`.
- Comments carry `authorId`, `postId`/`jobPostingId`, `createdAt` and `replies: []`.
- Errors are 500.
- **Variants:**
  - `job`: feed + detail;
  - `post`: feed + detail;
  - `postComment`: by-post + `getComment`;
  - `jobComment`: by-job + `getComment`.
  - "×4" means all four variants.
- Arguments are the clicked copy as cached at click time, unless a test says *stale arg*.

| # | Test | Fixture specifics | Status today (failing assertion) |
|---|---|---|---|
| A1 | Same-key requests serialize; other keys don't (×4) | Two upvotes → 1 PATCH after `flush()`; release it → the 2nd appears. Vote + edit on one id → 2 in flight. Two ids → 2 in flight | **RED**: 2 same-key PATCHes |
| A2 | Same-direction race (×4 ×{up,down}) | Start `{0,0,f,f}`. A and B go the same direction. A→500 → all copies `{1,true}`. B→200 `{upvotes:1,isUpvoted:true}`. GET returns the same. Final `{1,true}`; down mirrors | **RED**: `{0,false}` after A and at the end (`p2-red`) |
| A2b | Opposite-direction races (job, post) | (i) Start **downvoted** `{0,1,f,t}`: A up, B down, A→500 → all `{0,0,f,f}`; B→200 `{0,0,f,f}` → final `{0,0,f,f}`. (ii) Start **upvoted**: A down, B up, mirrored → final `{0,0,f,f}`. (iii) Start neutral: A up, B down, A→500, B→200 `{0,1,f,t}` | (i) **RED**: `0,1,false,true` after A and at the end. (ii) **RED**: `1,0,true,false`. (iii) **guard** (`p4 (a)`) |
| A3 | C issued between A's failure and B's settle (job) | A up →500. Click C (current-cache arg) → `{0,false}`. B→`{1,true}`; C→`{0,false}`; GET `{0,false}` | **RED**: `{1,true}` after C and at the end (`p2-red`) |
| A4 | **A succeeds, then B fails** (job; serialized order) | A→200 `{1,true}`; B→500, sent after A (per A1); GET `{1,true}`; final `{1,true}` | **Guard** |
| A5 | All-failed group (×4) | A and B upvote, both →500. Hold the GET → all copies `{0,false}`. Release `{0,false}` → unchanged | **RED**: `{1,true}` (`p2-red`) |
| A6 | Lone success shows server values; transform runs (×4 ×{up,down}) | Server returns `upvotes:7`, `createdAt:'2026-01-01T00:00:00Z'` → every copy shows 7 before any refetch. `unwrap()` returns `createdAt === '2026-01-01T00:00:00.000Z'`. For edits, `unwrap()` returns the raw `createdAt` unchanged | Counts **RED** (optimistic 1). Date is a **guard** today (`p4 (a)`: `.000Z`); goes RED if a vote `transform` is dropped |
| A7 | Lone failure rolls back immediately (×4) | A→500, GET held → original values before release | **Guard** for job/post/postComment. **RED** for jobComment (by-job stays `{1,true}`; `commentsSlice.ts:354-355`) |
| A8 | Failure → exactly one reconcile GET, fanned out (×4) | A→500; GET `upvotes:3` → every copy 3. Variant: GET→500 → copies keep the rolled-back state | **RED**: no GET |
| A9 | Stale argument, double click (job, post) | Both clicks pass the **original** object → `{0,false}` once both intents are applied | **RED**: `{1,true}` |
| A10 | Edit race (job, post, postComment, jobComment) | A "B1"→500; B "B2"→200 echoing B2. Job: feed and detail subscribed; hold the success-invalidation reads (`/jobPostings/feed`, `/jobPostings/jp1`) → "B2" everywhere; release them with B2 → still B2 | **RED**: job shows `T0` before the refetch; post/comment end at `T0` |
| A11 | Edit failure, lone and all-failed (×4) | Lone 500 → original. Two edits, both 500 → original | **Guard**; **RED** for jobComment (`commentsSlice.ts:626-628`) |
| A12 | `updateJobPosting` failure doesn't invalidate | Lone edit →500 → only the reconcile GET; zero `/jobPostings/feed` requests | **RED**: feed and detail refetch (`jobPostingsSlice.ts:330`) |
| A13 | A read lands while groups are active (post) | (a) Vote up pending. Force-refetch `getPost` returning `{0,false}` and release it **with no settle after** → detail `{1,true}` at once. (b) Vote up and edit title→X pending. Stale GET `{0,false,T0}`. Vote→200 `{1,true}` → `{1,true,X}`. Edit→200 X → `{1,true,X}` in feed and detail | (a) **RED**: `{0,false}`. (b) **RED**: `{0,false,T0}` |
| A14 | Reply vote (postComment and jobComment replies) | Reply nested in the list and in `getComment(parentId)`. Lone success 7 → every nested copy 7. Race as in A2 | **RED**: nested copies never patched |
| A15 | Search copies (job, post) | Prime `searchJobPosts({query:'x'})` / `searchPosts('x')`. Success 7 → entity 7. Failure → original | Success **RED** (`p2-red`); failure is a **guard** |
| A16 | Duplicate rows across feed pages (job, post) | `jp1` on pages 1 and 2 → both `{1,true}`, then both 7 | **RED**: only the first row (`jobPostingsSlice.ts:200`) |
| A17 | Missing copies (job, comment) | (a) No caches → PATCH sent, no throw. (b) Feed only + detail pending → feed patched. (c) The pending detail then fulfils with server data `{0,false}` while the group is pending → the overlay `{1,true}` is re-applied to it at once | (a) and (b) **guard**. (c) **RED**: the detail stays `{0,false}` (no re-apply today; GPT R5 note) |
| A18 | Reset (job) | (a) A in flight, B queued; reset → both reject (AbortError); re-prime; release A → 1 PATCH total, no extra GET, caches unchanged. (b) A→500; reset while the reconcile waits on a held running detail GET; release → no further GET; detail entry `uninitialized` | (a) **RED** only on the PATCH count (2 today). (b) **Guard**: no reconcile today |
| A19 | Store isolation | Group pending in store 1; store 2 votes the same id → its own seed and writes | **Guard** |
| A20 | Old GET after the field write: 7→0 (job) | (i) Hold a forced read, then upvote. PATCH→200 `upvotes:7`. Release the old GET `{0}` → feed and detail 7. (ii) Two intents: A→200 `{1}`, B pending. An old GET sent before A is released between the two settles → display re-applied. B→200 `{0}` → `{0}`. A second old GET released after drain → still `{0}` | (i) **RED**: detail 0, feed 1 (`p4 (a)`). (ii) **RED** |
| A21 | Epoch: a newer group drains before the older reconcile (job) | G1: A→500; reconcile GET held (`{0,false}` snapshot). G2: B starts, →200 `{1,true}`, drains. Release G1's GET → every copy `{1,true}`: G1's fan-out is skipped, and the detail entry is corrected by G2's guard | **Guard** (no reconcile today; flush-based) |
| A22 | Per-occurrence preimage through a mid-group read (job) | Feed `upvotes:0`, detail `4`. Click up from the feed copy → both show 1. A detail force-read returns `5` mid-group; the display is re-applied. PATCH→500, reconcile→500 → feed 0, detail 5 | **RED**: detail 4, because `undo` replays the old inverse patch. The no-read variant (feed 0, detail 4) is a **guard** |
| A23 | Partial-edit race on disjoint fields | (i) Job: A title `' t1 '`→200 `{title:'t1'}`; B budget 50→200 `{title:'t1',budget:50}`; invalidation reads held → feed and detail `{t1,50}`. (ii) Post: A title `' t1 '`→200 `'t1'`; B content `'C2'`→500; reconcile→500 → feed and detail `['t1','C0']` | (i) **RED**: `' t1 '` until the refetch. (ii) **RED**: `[' t1 ','C0']` (`p4 (a)`) |
| A24 | Two failed groups back to back (job) | (a) G1→500 → reconcile GET sent and held. G2→500 after that GET was sent. Release → exactly one more GET, sent after G2's PATCH response. (b) GPT N5 variant: G1→500 while a component `refetch()` of the detail is pending. In a reaction on that read, a second component `refetch()` starts and then G2→500 settles. Release in order → the reconcile waits out both reads and sends exactly one fresh trailing GET after G2 (3 detail GETs in total) | **RED**: 0 reconcile GETs |
| A25 | Manual `.abort()` counts as a failure (job) | `.abort()` a queued upvote → no PATCH for it; intent dropped; one reconcile GET | **RED**: 0 GETs |
| A26 | Infinite append vs rollback (job; real `getJobsCursor`, page 2 held) | (i) Up on page-1 `jp1` (0) → 1. `fetchNextPage` starts and fulfils while the vote is pending (page 1 carried with 1). PATCH→500, reconcile→500 → page 1 `0`, so a carried `1` never became the preimage. (ii) Up → 1; `fetchNextPage` starts; PATCH→500 → page 1 `0`. Reconcile GET held; release page 2 → page 1 still `0`. Variant: reconcile→500 → still `0`. (iii) `jp1` on page 1 (0) and page 2 (4), both loaded. Up → both show 1. PATCH→500, reconcile→500 → `[0, 4]` | (i) **Guard** (`p8`: `[0]`). (ii) **RED**: `[1]` (`p8`, GPT `p6`). (iii) **RED** on the pending display (`[1, 4]`); the after-fail `[0, 4]` is a **guard** (`p8`) |
| A27 | Session token survives focus and online events | `sessionToken` captured; dispatch `onFocus()` and `onOnline()` (`@reduxjs/toolkit/query`); flush → token unchanged, and no `apiSession` refetch | **Guard** (the API config defaults are `false`, `rtk:1916-1917`); pins Opus R3-3 |

---

## B. #459: remaining cache gaps

### B1. Deleted job posting stays in the detail cache

**Current code**
- `deleteJobPosting.onQueryStarted` (`jobPostingsSlice.ts:383-421`) removes the posting from the **first** feed page that has it (`:393-404`), then runs a no-op `Object.assign(d, null)` (`:409-417`).
- Related tags: `{JobPosting,id}` (`:103`), `{SimilarJobs,id}` (`:111`), `{JobApplicationList,id}` (`:441`), `{Comment,"LIST-JOB/<id>"}` (`commentsSlice.ts:66`).
- The server returns 204 on delete (`JobPostingsController.cs:251-259`) and 404 for a missing GET (`:93-100`).
- **`JobApplicationsPage.tsx:197-206` never reads `jobError` once data is cached.**
  - `currentData` keeps the stale posting after a rejected refetch, because `rtk:1448-1453` sets only `status`/`error`.
  - When the applications refetch then fails with 500, the page renders both stale payloads (GPT R6).

**Fix**
1. After `queryFulfilled`, remove the posting from **every** page: `for (const page of draft.pages) page.jobPostings = page.jobPostings.filter(p => p.id !== postingId)`.
2. Then `dispatch(util.invalidateTags([{type:"JobPosting",id}, {type:"SimilarJobs",id}, {type:"JobApplicationList",id}, {type:"Comment",id:`LIST-JOB/${id}`}]))`, and delete the `Object.assign` block.
3. **Add a code comment (O8): the feed patch must run first.** `updateQueryData` with `updateProvided=true` (`rtk:817`) recomputes the feed's tags, so `{JobPosting,id}` stops matching the feed. Without that ordering, an unsubscribed feed is removed and a subscribed one refetched (`rtk:2479-2510`).
4. **Resulting semantics:**
   - Unsubscribed entries are removed.
   - Subscribed ones refetch and end `rejected` 404, keeping their old `data`.
   - Invalidation waits while any request is pending (`rtk:2483`). Until then the entry stays `fulfilled` (`p3`); the 404 lands after the flush.
5. **Readers branch on the error, not on data.**
   - `JobPostingFromUrlPage.tsx:95` (`error || !jobPosting`) and `EditJobPostingPage.tsx:205` (`isErrorJobPosting || !jobPosting`) already do.
   - **`JobApplicationsPage.tsx:205-206`** must too: add `(jobError && "status" in jobError && [401, 403, 404].includes(jobError.status as number))` to the not-found condition, next to the existing `applicationsError` check.
6. **Page guards.** Add a top-level `if (deleteResult.isSuccess) return null;` after all hooks, so hook order is unchanged:
   - `JobPostingFromFeedPage.tsx`: after the effect (`:23-37`), before `:39`;
   - `JobPostingFromUrlPage.tsx`: after `:26-42`, before the `isFetching` branch at `:44`.
   - This prevents the `<Navigate>` redirect, the `jobPosting={undefined}` fall-through (FromFeed `:80-85`), and any skeleton or "Post Not Found" flash before `navigate("/home")`.
7. **Out of scope:**
   - search and recommendation copies;
   - a tombstone/purge design;
   - the forbidden-DELETE 204 (see Risks).

**Tests: new `client/tests/job-posting-delete.test.mjs` (LF)**
- **Fixtures:** realistic postings. DELETE → 204. GET `/jobPostings/jp1` after the delete → 404 ProblemDetails.
- **Mounted tests** reuse the linkedom harness from `job-application-rejection.test.mjs:79-108`.

| # | Test | Specifics | Status today |
|---|---|---|---|
| B1-1 | Unsubscribed detail is removed; reopening hits the network → `isError` 404 | Prime `getJobPosting('jp1')`, `.unsubscribe()`; feed subscribed; delete | **RED**: stale fulfilled entry, no GET |
| B1-2 | Subscribed detail → exactly one refetch → `isError` 404; unsubscribe and reopen within 300 s → still `isError` | — | **RED**: 0 refetches |
| B1-3 | Unsubscribed feed stays `fulfilled` minus `jp1`, with zero `/feed` requests | Feed `[jp1, jp2]` | **Guard** (pins step 3) |
| B1-4 | Posting removed from every page | `jp1` on pages 1 and 2 | **RED**: page 2 keeps `jp1` |
| B1-5 | Four related tags: `jp1` entries refetch or are removed; `jp2` entries untouched | Similar, applications and by-job comments, for `jp1` and `jp2` | **RED** for `jp1`; **guard** for `jp2` |
| B1-6 | Stale detail GET in flight | Defer the detail GET; DELETE 204; release; flush → one more GET → 404 `isError` | **RED**: ends fulfilled and stale |
| B1-7 | DELETE →500 changes nothing | — | **Guard** |
| B1-8 | Delayed flush | Hold an unrelated `getJobPosting('jp2')`. DELETE 204 → `jp1` detail still `fulfilled` (documented). Release `jp2` → exactly one `jp1` GET → 404 `isError` | **RED**: no `jp1` GET |
| B1-9 | Mounted `JobApplicationsPage` (`/jobs/jp1/applications`) with posting and applications cached. Invalidate as the delete does; detail → 404, applications → 500 → renders "Job not found", not the stale title or rows | Route and fixtures from `job-application-rejection.test.mjs` | **RED**: stale posting title rendered |

The page guards from step 6 are checked in the browser (see Verification).

### B2. Offer-detail query calls a route that doesn't exist
**Decision:** remove `getJobOfferById` (`jobOffersSlice.ts:125-128`) and `useGetJobOfferByIdQuery` (`:149`).
- `JobOffersController.cs:25-62` has no `GET offers/{offerId}`.
- The only other reference is `client/tests/review-regressions.test.mjs:158`.

**Tests**
- **Rewrite** `review-regressions.test.mjs:143-165` as "status and delete refetch the subscribed sent/received offer lists". All of these are **guards**:
  1. With both lists subscribed, `updateJobOfferStatus('offer-1')` causes exactly one more `/jobs/offers/received` read.
  2. `deleteJobOffer('offer-1')` causes exactly one more `/jobs/offers` read.
  3. Before any removal, `apiSlice.util.selectInvalidatedBy(state, [{type:"JobOffer", id:"offer-2"}])` contains both list keys. **`offer-2`** is still present in both lists (GPT R8 note; `jobOffersSlice.ts:112,122`).
- **Add** to `job-cache-invalidation.test.mjs` (next to `:23`): `getJobOfferById` and `useGetJobOfferByIdQuery` are `undefined`. **RED.**

### B3. Chat loses live messages

**Current code**
- **`onCacheEntryAdded`** (`messagesSlice.ts:26-70`):
  - It awaits `connection.start()` (`:36`) **before** registering `ReceiveMessage` (`:41-53`).
  - It doesn't buffer until `cacheDataLoaded`, so frames for an entry without data are dropped.
  - Fulfilled GETs replace the data (`rtk:1327-1329`), and nothing resyncs after a reconnect.
- **Identity and events:**
  - Identity is the raw composite string (`:12-13`). `appendMessage` scans and re-sorts per message (`:15-19`).
  - `newMessageReceived` (`:8-10`) fires for every matching frame (`:51`) and has no listeners in `client/src`.
  - `sendMessage` patches only a loaded entry (`:79-90`).
- **`ChatComponent.tsx:27-31` reads `data`.**
  - While a new `chatId` is pending or errored, `data` is the previous argument's result (`rtk-query-react.modern.mjs:146-159`); `currentData` is the argument-scoped value.
  - `JobDetailsPage.tsx:220-224` doesn't key the component by chat.
  - The error panel (`:189-197`) hides cached data. Messages are keyed by index (`:114`).
- **Readiness:**
  - `MessagingHub.OnConnectedAsync` (`Notifications/Messaging/MessagingHub.cs:33-53`) resolves the profile and joins the group **after** the handshake. So JS `start()` or `onreconnected` doesn't mean the connection is in its group.
  - The integration harness already waits for a group frame for exactly this reason (`MessagingHubSeparationTests.cs:354`).
  - The server re-runs `OnConnectedAsync` on every reconnect.
- **DTOs:**
  - The hub frame is `Notifications.Models.Message` (`Message.cs:27-62`, no `Id`). It's built at `MessagingService.cs:264-272` and sent via `MessageRealtimePublisher.cs:25-31`.
  - The POST response is `MessageResponse` (`MessageResponse.cs:13-42`, no `Id`), returned at `MessagingService.cs:280`.
- **Timestamps:**
  - `CreatedAt = DateTime.UtcNow` (`ExpertBridgeDbContext.cs:403`) has 100 ns precision, so live and POST values have up to 7 fractional digits.
  - History comes from `timestamp with time zone` (model snapshot, Message `CreatedAt`), which is µs, `Kind=Utc`, with a trailing `Z`.
  - `System.Text.Json` trims trailing zeros, so 0–7 fractional digits occur.

**Server (additive)**
1. **Message `Id`.**
   - Add `public required string Id { get; set; }` to `MessageResponse` (LF) and `Notifications.Models.Message` (CRLF).
   - Map it in `MessageQueries.cs:35-42` (`Id = m.Id`; this is the only constructor, and `:22-26` delegates to it) and in `MessagingService.cs:264-272` (`Id = message.Id`).
   - Fix the test construction sites: `MessageRealtimePublisherTests.cs:35-42` (`Id = "message-1"`) and `MessagingHubSeparationTests.cs:404-407` (`Id = marker`).
2. **`MessagingReady`** (`MessagingHub.cs`, LF).
   - Add `Task MessagingReady();` to `IMessagingClient` (`:11-15`), documented as "sent only to the caller, after the connection joined its profile group".
   - In `OnConnectedAsync`, after `AddToGroupAsync` (`:51`): `await Clients.Caller.MessagingReady();`, then `base.OnConnectedAsync()`.
   - **Build fix:** `FailingMessagingHubContext` (`MessagingHubSeparationTests.cs:554-573`) implements `IMessagingClient`, so it must add `public Task MessagingReady() => Task.CompletedTask;`. The `DispatchProxy` in `MessageRealtimePublisherTests.cs:85-97` is never called with it.
   - Messaging hub only; the notifications hub is unchanged.
3. Keep `ReceiverId` and routing unchanged.

**Client**
0. **Extend `signalr-double.mjs` (LF) first.**
   - Add `onreconnecting(cb)`, `onreconnected(cb)` and `onclose(cb)`, each in its own set (not in `handlers`).
   - Add `hubs.fireReconnecting(url)` and `hubs.fireReconnected(url)`.
   - `MessagingReady` is an ordinary hub event; tests send it with `hubs.emit(MESSAGING_HUB, 'MessagingReady')`.
   - **Deliberately update** `realtime-hubs.test.mjs:53` to `assert.deepEqual([...hubs.latest(MESSAGING_HUB).handlers.keys()].sort(), ['MessagingReady', 'ReceiveMessage'])`. The explicit `.sort()` is needed (Opus R3-4): `handlers` is a `Map`, so its keys come out in registration order, and `ReceiveMessage` is registered first. Also add `assert.equal(hubs.emit(NOTIFICATIONS_HUB, 'MessagingReady'), 0)`. Why: the test's intent, that each hub handles only its own events, still holds because `MessagingReady` is a messaging-hub event. Hiding a real handler in the double would make it lie.
   - The double never adds an `id`.
1. **Type:** `MessageResponse.id?: string` (`messages/types.ts:1-7`, CRLF).
2. **Microsecond identity** (`messagesSlice.ts`).
   - **`epochMicros(createdAt)`:** match against `^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?(Z|[+-]\d\d:\d\d)?$`.
     - Seconds: `Date.parse(base + (zone ?? "Z"))`. A string without a zone is treated as UTC; plain `Date.parse` would read it as local time.
     - Fraction: `(digits ?? "").padEnd(6, "0").slice(0, 6)`, which truncates 100 ns to µs.
     - Result: `secondsMs * 1000 + Number(frac)`. That's about 1.8e15, below 2^53, so it's exact.
     - Unparseable strings fall back to the raw string.
   - **Truncation, not rounding:** Npgsql encodes `DateTime` as integer µs (ticks/10). S1 pins this empirically; if it fails, switch `slice` to rounding.
   - `tuple = chatId|senderId|epochMicros|content`.
   - **Matching rules:**
     - **Both have an `id`:** they match when the ids are equal. Distinct ids never collapse.
     - **Only one has an `id`:** they match on an exact tuple, and the legacy row is **upgraded**. That happens only on the Immer draft (`draftRow.id = incoming.id`) or on a detached index record (step 3).
     - **Neither has an `id`:** they match on an exact tuple. Identical legacy tuples collapse into one row; that's today's behaviour, now documented.
     - (Opus N6) An upgrade can merge two different messages only if sender, content and µs timestamp are all equal. Accepted.
3. **`class MessageIndex`** (an id map plus a tuple map) with `find(m)`, `add(m)` and `upgrade(rec, id)`. It stores **detached identity records** (GPT N7):
   - `add` stores `Object.freeze({ id: m.id, tuple: tuple(m) })`, never the frame object `m`.
   - `upgrade` replaces the record immutably: it builds `Object.freeze({ ...rec, id })` and re-sets both maps.
   - Reason: `mergeMessages` inserts rows into an Immer draft, and Immer freezes what it receives. A shared frame object becomes frozen, and a later in-place upgrade throws `Cannot add property id, object is not extensible` (`p6`).
   - **`mergeMessages(draft, incoming)`** builds one index over the draft rows. It upgrades **draft** rows in place, and pushes a **shallow copy** (`{ ...m }`) of each unmatched incoming message, so caller-owned objects (frames, the POST result, buffered items) are never mutated or frozen. It then sorts **once** by `(epochMicros, raw createdAt)`. `p7` N7: no error, 1 row with `id: 'm1'`, 1 action, and the frame isn't frozen, in both orders.
   - It's used for the endpoint `merge`, buffer flushes, live inserts and POST inserts.
   - The endpoint uses `merge: (current, incoming) => { mergeMessages(current, incoming); }`. The first load assigns directly (`rtk:1308-1326`).
   - **Union retention:** there's no message delete path (no `HttpDelete` in `MessagesController`), although `Message` is `ISoftDeletable` (`Message.cs:17`). Add a code comment that `merge` must become authoritative if deletion is ever added.
4. **`onCacheEntryAdded`** (follows `notificationsSlice.ts:79-134`):
   1. Build the connection. State: `buffer: MessageResponse[] | null = []`, `removed = false`, `ready = false`, `fallback?: timeout`, `seenLive = new MessageIndex()`.
      - Create the lifecycle token `const lifecycle = {}` and record it in S-2's `lifecycles` registry under this entry's key, before the first `await` (GPT N1).
   2. `catchUp = () => refetchAfterPending(lifecycleApi, "getMessagesByChatId", chatId, { lifecycle })` (S-2). It runs only while this lifecycle owns the key in the same session.
   3. `insert(msgs)`: return if `removed`; push to `buffer` while it's non-null, else `updateCachedData(d => mergeMessages(d, msgs))`.
   4. Register `insert` in `WeakMap<Dispatch, Map<chatId, insert>>` for `sendMessage`.
   5. `on("ReceiveMessage", m => { if (removed || m.chatId !== chatId) return; const seen = seenLive.find(m); if (seen) { if (m.id && !seen.id) seenLive.upgrade(seen, m.id); } else { seenLive.add(m); dispatch(newMessageReceived(m)); } insert([m]); })`. The action fires once per unique live arrival, using the same cross-format matcher.
   6. `on("MessagingReady", () => { if (removed) return; ready = true; clearTimeout(fallback); void catchUp(); })`. Register it **before** `start`: the server sends it right after the handshake, so it can be processed before `start()` resolves (`HubConnection.js:529-531`).
   7. `onreconnecting(() => { ready = false; clearTimeout(fallback); })`.
   8. `armFallback = () => { if (ready || removed) return; clearTimeout(fallback); fallback = setTimeout(() => { if (!ready && !removed) void catchUp(); }, READY_FALLBACK_MS /* 3000 */); }`. This is the fallback for an old API.
   9. `onreconnected(armFallback)`.
   10. `void cacheDataLoaded.then(() => { const b = buffer; buffer = null; if (b?.length) insert(b); }, () => { buffer = null; })`.
   11. `void cacheEntryRemoved.then(() => { removed = true; buffer = null; clearTimeout(fallback); unregister the sink and the lifecycle token if they're still ours; void connection.stop().catch(log); })`, hooked **before** `start`.
   12. `try { await connection.start(); if (removed) await connection.stop(); else armFallback(); } catch (e) { log }`, then `await cacheEntryRemoved`.
   - **What this covers:**
     - The catch-up on `MessagingReady` closes the gap between the history snapshot and group membership, on the first connect and on every reconnect. Cost: one extra GET per chat open.
     - With an old API, the catch-up runs 3 s after `start` or `onreconnected`.
     - An old client on the new API ignores `MessagingReady`; SignalR JS only logs a warning (`HubConnection.js:576-586`).
   - **Initial-load error:**
     - `cacheDataLoaded` stays pending (`rtk:2386-2407`), so the buffer keeps live frames.
     - Recovery comes from Retry (step 6) or a later catch-up.
     - The buffer is cleared on removal.
5. **Sender path:** on success, `sendMessage.onQueryStarted` calls the registered sink for `chatId`, which buffers while history is pending. Otherwise it falls back to `updateQueryData` + `mergeMessages`.
6. **`ChatComponent.tsx`** (CRLF).
   - Read `{ currentData, error, isFetching, refetch }`. **Never `data`**, which can be the previous chat's.
   - `loaded = currentData !== undefined`; an empty array counts as loaded.
   - **Render rules:**
     - Not loaded, no error: spinner.
     - Not loaded with an error, or any 401/403/404: the fatal panel (`:189-197`) plus a **Retry** button (`refetch`).
     - Loaded with another error: the chat and composer, plus a one-line "Couldn't refresh messages · Retry" banner.
   - Keys: `key={msg.id ?? `${msg.chatId}-${index}`}` (`:114`).

**Tests: new `client/tests/chat-live-merge.test.mjs` (LF), with the extended double**
- **Fixtures:**
  - *legacy server*: no `id` anywhere;
  - *new server*: frames and history carry the same `id`;
  - live/POST `createdAt` has 7 digits (`…00.1234567Z`), history has 6 (`…00.123456Z`);
  - frames include `receiverId`.
- A recording middleware captures `messages/newMessageReceived`.
- **Timers:** `mock.timers.enable({ apis: ['setTimeout'] })` from `node:test`. `p4 (d)`: RTK works under it, and a 3000 ms callback fires exactly at 3000.
- `afterEach` resets the API state, which also clears the fallback timer.

| # | Test | Specifics | Status today |
|---|---|---|---|
| C1 | Frame during pending history, absent from it → shown once, sorted | Deferred GET; emit `live`; resolve `[h1]` | **RED**: only `h1` |
| C2 | Frame during a refetch whose response lacks it → kept | Loaded `[h1]`; refetch deferred; emit; resolve `[h1]` | **RED**: dropped |
| C3 | New server: frame arrives after history that already has it (same id, 7 vs 6 digits) → once | — | **RED**: duplicated |
| C4 | Mixed versions, both orders → one row | (a) Legacy history (6 digits), then an id frame (7 digits) → one row, upgraded to the id. (b) Id history, then a legacy frame for the same message → one row, keeps the id | **RED** both (raw strings differ) |
| C5 | Duplicates → one row, **one** `newMessageReceived` | (a) Same id twice. (b) Legacy frame twice. (c) History **loaded and awaited before the first frame**; then a legacy frame, then its id-bearing copy (same 7-digit `createdAt`) → no throw, one cached row upgraded to `id: 'm1'`, one action. (d) Same as (c) in reverse order (id frame first, then legacy) → no throw, one row keeping `m1`, one action | **RED**: 2 actions in each case. (c) also fails on the id: the row stays `id: undefined` (`p8`) |
| C6 | Same id, different tuples → one row | Frame and history differ in `createdAt` minute | **RED**: 2 rows |
| C7 | Distinct ids, identical tuples → two rows | — | **RED**: collapsed |
| C8 | Legacy: identical tuples collapse (documented) | — | **Guard** |
| C8b | Legacy: rows differing below 1 ms (`…123001Z` vs `…123999Z`) → two rows | — | **Guard** (protects against ms identity, `p3`) |
| C9 | `MessagingReady` after a reconnect → exactly one forced GET; its extra row merges | `fireReconnecting`, `fireReconnected`, `emit('MessagingReady')` | **RED**: no GET |
| C9b | Old server: reconnect without `MessagingReady` → no GET at 2999 ms, one GET at 3000 ms | `mock.timers.tick` | **RED** |
| C9c | `MessagingReady` before the `onreconnected` callback → exactly one GET, none at 3000 ms | — | **RED** (no GET) |
| C10 | Two readiness triggers separated by a GET snapshot | (a) Ready #1 → catch-up GET sent and held. Ready #2. Release → exactly one more GET, merged. (b) GPT N5 variant: ready #1 while the initial GET is held. In a reaction on that GET, the component calls `refetch()` (GET #2), then ready #2 arrives. Release GET #1, then GET #2 → exactly **one** trailing fresh GET (#3), sent after #2 settled | **RED**: no catch-up GET |
| C11 | First connect: initial GET, then `MessagingReady` → one catch-up GET after the initial one; without `MessagingReady` → the GET comes at 3000 ms | — | **RED** |
| C12 | Removal while history is pending → `stop` once; later frames ignored; no throw | `resetApiState` before resolving the GET | **Guard** |
| C12b | Reset while the catch-up waits on the running GET → `hubs.to(MESSAGING_HUB).length === 1`, no GET after the reset, entry `uninitialized` | Ready during the held initial GET; reset; release | **Guard** today (no catch-up); pins S-2 |
| C12c | Replacement under the same key and session (GPT N1). Ready during the held initial GET → the old lifecycle's catch-up waits. `unsubscribe()` plus `removeQueryResult` remove the entry; the old hub stops once. Subscribe again → the replacement lifecycle with its own hub; its GET → `[h5]`. Release the old GET → no extra GET (2 in total); data still `[h5]` | — | **Guard** today (no catch-up); pins S-2's lifecycle check (`p7` N1, GPT `p6`) |
| C13 | Removal while `start` is pending → `stop` before `start` resolves; no catch-up; no GET at 3000 ms | Deferred `onStart` | **RED**: stop waits for start |
| C14 | Recovery after a failed first load | GET→500; emit `live`; `refetch()`→`[h1]` → `[h1, live]` | **RED** |
| C15 | POST succeeds before stale history lands | History deferred; `sendMessage` 200 `{id:m2}`; history `[h1]` → `[h1, m2]` | **RED** |
| C16 | Mounted `ChatComponent` (linkedom harness; stub `scrollIntoView` and `focus` on linkedom's element prototype, which lacks both) | (a) Chat A loaded `[a1]`; rerender with chat B, whose GET is held → `a1` not in the DOM; B→500 → fatal panel with Retry. (b) Loaded `[h1]`, refetch→500 → `h1` and the composer stay; banner + Retry. (c) Loaded `[]`, refetch→500 → banner, not fatal. (d) Loaded `[h1]`, refetch→404 → fatal | (a) **RED**: `a1` shown under B; no Retry. (b) and (c) **RED**: panel only. (d) **Guard** |
| C17 | Frame for another `chatId` is ignored | — | **Guard** |
| C18 | Existing chat tests stay green, with the deliberate `realtime-hubs.test.mjs:53` update (`.sort()`) | They **do** arm the 3 s fallback (`start()` resolves and no `MessagingReady` arrives). They stay free of catch-up GETs only because their `afterEach` resets the API state within 3 s, which clears the timer (`realtime-hubs.test.mjs`; `review-regressions.test.mjs:11-12`). Don't remove that `afterEach` (Opus R3-5) | **Guard** |

**Server tests**
- **S1 (integration):** extend `ChatSend_DeliversFullMessage…` (`MessagingHubSeparationTests.cs:61-113`).
  - On the POST response, the recipient's `ReceiveMessage` frame and `history[0]`, use `TryGetProperty("id", …)`: present, non-empty and equal. **RED** (an assertion, not a compile error).
  - Also assert that history `createdAt` equals POST `createdAt` truncated to 6 digits. This pins Npgsql truncation; **guard**.
- **S2 (unit):** in `MessageQueriesTests.cs`, assert `result.Id == "msg1"` in `Project_AllProperties` (`:29-53`), and add an entity-overload test. These are guards; they can't compile before the property exists.
- **S3:** `MessageRealtimePublisherTests.cs:35-42` passes with `Id` set. **Guard.**
- **S4 (integration, new): `MessagingReady_ArrivesOnlyAfterTheGroupJoin`.**
  1. `StartAsync(publisher, configure)` (`:283`) registers a gated `INotificationProfileGroupResolver`. It wraps `ActivatorUtilities.CreateInstance<NotificationProfileGroupResolver>(sp)` and awaits a `TaskCompletionSource` before delegating to `GetProfileIdAsync`. `configure` runs at `:315`, after the default registration at `:312`, so it wins.
  2. Connect with `Participant.Build(api, MessagingHubPath, email)` (`:366`). Register `On("MessagingReady", …)` and `On<JsonElement>("ReceiveMessage", …)`.
  3. After `StartAsync`: `ready.Task.IsCompleted.ShouldBeFalse()`.
  4. Open the gate. `MessagingReady` must arrive within 10 s (`Task.WhenAny`, then `ShouldBeTrue`).
  5. Send **one** `ReceiveMessage` to `Group(profileId)` via `IHubContext<MessagingHub, IMessagingClient>`. It must arrive within 5 s.
  - **RED:** `MessagingReady` never arrives, so step 4 fails its assertion.

---

## Verification (implementer, before reporting)
- **Client** (`cd client`):
  - `npm run test:client`: report pass/fail counts (baseline 85).
  - `npm run lint -- --quiet`.
  - `npx tsc --noEmit -p tsconfig.app.json`, then `npm run build` (`tsc -b`, `package.json:11`). Don't use a bare root `tsc`: `tsconfig.json` is a solution file with empty `files`.
- **Server** (`cd server`):
  - `dotnet build ExpertBridge.slnx`: 0 errors.
  - `dotnet test ExpertBridge.Tests.Unit/ExpertBridge.Tests.Unit.csproj`: report counts.
  - `dotnet test ExpertBridge.Tests.Integration/ExpertBridge.Tests.Integration.csproj --filter 'FullyQualifiedName~Messag'`: report counts. This needs Docker (Testcontainers); if Docker is unavailable, report the run as blocked rather than skipping it silently.
- **Whitespace:** `git -c core.whitespace=cr-at-eol diff --check`, and check the CRLF files with `git ls-files --eol`.
- **RED evidence:** paste the failing assertion for every test marked RED, captured before its fix.
- **Browser** (local dev server against a local API):
  - Delete a posting from the feed page and from `/job/:id`. Both land on `/home` with no flash.
  - Open one chat in two browsers. Cut **only the recipient's** network (DevTools offline) while the sender keeps sending, then restore it. Messages sent meanwhile appear exactly once after `MessagingReady`.

## Deploy notes
- All three image workflows rebuild on `server/**` pushes (`.github/workflows/build-{api,admin,worker}-docker-image.yml:3-8`). Only the **API** needs rolling out.
- **Either deploy order is safe:**
  - An old client on the new API ignores `id` and warns about `MessagingReady`.
  - A new client on the old API uses the µs legacy tuple and the 3 s catch-up fallback.
  - C4, C8, C9b and C11 cover these mixed cases.
- **Client:** `client/netlify.toml` defines only build and publish. Confirm in the Netlify UI that auto-publish on `main` is enabled.
- No migration.

## Risks
- **A: complexity.**
  - Groups, guards and read tracking all live in `optimisticEntity.ts`.
  - Mitigation: every rule has a dedicated test (A13, A17, A20–A25), and the locator table is the single source of copies.
- **A: queued votes add latency** for rapid clicks on the same entity. The display stays instant.
- **A: guards override a pre-drain read's touched fields.** Another user's concurrent change in that window shows on the next fetch.
- **A: a forgotten vote `transform`** is caught by A6's `unwrap()` date assertion. Cached copies receive only tracked fields, so they can't catch it (Opus N4).
- **A: one extra GET per failed group,** bounded by user clicks and coalesced by S-2.
- **A: occurrence keys assume one page per page param.** That holds for the cursor feeds (`getJobsCursor`, `getPostsCursor`). If two pages ever share a param, their occurrences would collide; detection by page identity would still keep carried pages from refreshing preimages.
- **B1: a forbidden DELETE returns 204** (`JobPostingsController.cs:261-283`, deliberate).
  - Impact: a non-author who forces a delete sees the posting removed locally until the next fetch.
  - The delete UI is author-only; this is a known limitation, and no tombstone is added.
- **B1: invalidation waits while any request is pending** (`rtk:2483`). Readers branch on the error, and the deleting user is navigated away.
- **B3: one extra GET per chat open,** plus one per reconnect.
- **B3: the 3 s old-API fallback** misses a message only if the group join takes longer than 3 s.
- **B3: the union `merge` retains rows.** That's correct while there's no delete path; a code comment flags the dependency.
- **B3: if Npgsql rounds instead of truncating,** legacy-only matches miss 100 ns-boundary cases. S1 detects this; the fix is one line.

---

## Review resolution

### Round 1
| ID | Resolution |
|---|---|
| R1 | Per-key serialization with the guarantee scoped (design 1). Reconcile on any failure via S-2, including a trailing read (design 5). A1, A8, A24 |
| R2 | Rebased overlay; field-selective writes; all of an entity's active groups rewritten on every settle; overlays re-applied on every located read (design 4); post-drain guards; `updateJobPosting` invalidates on success only. A3, A4, A13, A20 |
| R3 | Per-occurrence preimages (round 3), compare-and-swap against each occurrence's `lastWritten`, refreshed only from network rows; session token + epochs; abort semantics. A17, A18, A19, A21, A22, A26 |
| R4 | Inventory table with patch/track/exclude decisions. A14–A16 |
| R5 | Coherent fixtures; opposite-direction races (A2b); `unwrap()` transform check (A6); RED/guard on every row; A4 renamed |
| R6 | Minor (parent decision). `JobApplicationsPage` consumes `jobError` (B1 step 5); page guards (step 6); B1-8 and B1-9. No tombstone; forbidden 204 in Risks |
| R7 | Removal from every page (B1 step 1); four tags plus an unrelated id (B1-5); search/recommendations out of scope |
| R8 | B2 rewrite checks the per-ID tag with `offer-2`, which is still present |
| R9 | `Id` on both DTOs; all three construction sites; S1 |
| R10 | S-2 generations and lifecycle tokens (round 3; replaces `requireEntry`); `MessagingReady`; cleanup hooked before `start`; C9–C13 |
| R11 | µs identity; upgrade only on an exact tuple; `seenLive` uses the same matcher. C3–C8b |
| R12 | `currentData` (B3 step 6); mounted C16; sender path through the sink (C15) |
| R13 | Bulk `MessageIndex` merge with a single sort; retention documented |
| R14 | Type-check and build commands, integration command with counts, deploy notes |
| O1 | `Id` plus µs canonicalization (a string without a zone = UTC); C3, C4 |
| O2 | A2 coherent fixture |
| O3 | A10 holds the refetches; A12 |
| O4 | Per-copy preimages replace the single-seed rollback (design 3) |
| O5 | `replies[]` traversal; A14 |
| O6 | `jobComment` variant in every ×4 test |
| O7 | Grep all of `client/`; B2 rewrite |
| O8 | Ordering comment; B1-3 |
| O9 | Top-level `isSuccess` guards (B1 step 6) |
| O10 | Double extended first (B3 client step 0) |
| O11 | Mirrors `notificationsSlice.ts:79-134` |
| O12 | S-2 |
| O13 | Sink path; C15 |
| O14 | Serialization + reconcile |
| O15 | `WeakMap<Dispatch>` registry; A19 |
| O16 | Principle: 500/400/404 fixtures |
| O17 | A6, A10 |
| O18 | Only the entity overload constructs `MessageResponse` |
| O19 | `msg.id ??` key |
| O20 | `newMessageReceived` once per unique live arrival, via `seenLive` |
| O21 | Similar/suggested excluded |

### Round 2: GPT
| ID | Resolution |
|---|---|
| GPT N1 (Blocker) | S-1 session token, re-checked after every `await`. S-2 coalesces only triggers that arrive before the send, then runs one trailing read. chat lifecycle token (round 3, replacing `requireEntry`); per-key epoch for A's reconcile (design 5). A18(b), A21, A24, C10, C12b; probe `p5` |
| GPT N2 (Major) | Server `MessagingReady` after the group join; client catch-up on ready, with a 3 s fallback; S4; C9–C11 |
| GPT N3 (Major) | `ChatComponent` uses `currentData`; mounted C16 covers switching chat A→B |
| GPT N4 (Major) | Monotonic `touched` set, with per-field seed and preimage captured on entry (design 3); A23 (i) and (ii) |
| GPT R1 (PARTIAL) | Guarantee scoped: a retry can double-toggle, but its response is still authoritative. Trailing reconcile via S-2 |
| GPT R2 (PARTIAL) | Read re-apply plus post-drain guards (design 4); A13(a), A20 |
| GPT R3 (PARTIAL) | Preimages refreshed on read and compared and swapped (round 2); made per occurrence in round 3 (see N6); A22, A26. Stale vote seed documented |
| GPT R5 (PARTIAL) | A2b; A6 `unwrap()` date check; A4 renamed |
| GPT R6 (PARTIAL) | As decided: `jobError`, page guards, B1-8 and B1-9; no tombstone; 204 in Risks |
| GPT R10 (PARTIAL) | S-2 + `MessagingReady` |
| GPT R11 (PARTIAL) | µs identity, `seenLive` matcher, C5, C8b |
| GPT R12 (PARTIAL) | `currentData`; C16 asserts on the UI |
| GPT corrections 3, 4, 6, 7 | Reset-only abandon, with manual abort treated as a failure (design 2); bound base-query type and `meta`; edits stay untransformed; A4 renamed; top-level `isSuccess` guards |

### Round 2: Opus
| ID | Resolution |
|---|---|
| O-N1 | S-1/S-2 generations and the lifecycle token (round 3); C12b, C12c |
| O-N2 | S-2 coalesces only before the send; A24 |
| O-N3 | Read re-apply (design 4); A13(a) |
| O-N4 | A6 `unwrap()` date assertion; Risks corrected |
| O-N5 | µs identity replaces ms; truncation pinned by S1 |
| O-N6 | Upgrade only on an exact µs tuple; merge risk documented (B3 client step 2) |
| O-N7 | C16's RED is an assertion on the mounted component; no helper module |

### Round 3: GPT
| ID | Resolution |
|---|---|
| GPT N1 (replacement) | Each lifecycle has its own token in S-2's `lifecycles` registry. `live()` requires that same token plus the unchanged session; it's checked before and after every `await` and before every `initiate`, and `requestId` is not used. Chat passes `{ lifecycle }` (B3 step 4.1–4.2). C12c; `p7` N1 (`GETs: 2`, replacement `5`) |
| GPT N5 (Major) | S-2 waits again while the same key is pending again, and clears `dirty` only at the real send boundary. A24(b), C10(b); `p7` N5 (`GETs: 3`, trailing read `true`) |
| GPT N6 (Major) | Per-occurrence preimages (`OccKey` uses the page param plus the row index). Carried pages are detected by identity with the start snapshot and never refresh a preimage. Rollback guards survive all-failed drains and re-assert preimages on carried occurrences, compare-and-swap guarded (A design 3–4). A26 (i)–(iii); `p7` N6, `p8` |
| GPT N7 (Major) | `seenLive` holds detached frozen records; cached rows are upgraded only on the draft; `mergeMessages` pushes shallow copies (B3 client step 3). C5(c)/(d); `p7` N7 |
| GPT R2 / R3 / R10 / R11 (NOT RESOLVED in round 3) | Resolved through N6 (R2, R3), N1 + N5 (R10) and N7 (R11) above |
| GPT R5 note | A17 now marks its re-apply part (c) RED separately from its guards |

### Round 3: Opus
| ID | Resolution |
|---|---|
| R3-1 | S-2 cleanup moved into an inner `try/finally` (the p5 shape); `p7` R3-1 gives `reads: 2` |
| R3-2 | Principle: the helpers import only `apiSlice` and address endpoints by name; transforms are passed in by the slices |
| R3-3 | The sentinel `initiate` pins `refetchOnFocus: false` and `refetchOnReconnect: false` (S-1); A27 |
| R3-4 | The `realtime-hubs.test.mjs:53` assertion uses an explicit `.sort()` (B3 client step 0) |
| R3-5 | C18 now states that the `afterEach` reset clears the armed 3 s fallback |

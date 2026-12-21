# ADR 0001: the viewer cache is a per-tree Redux Toolkit slice store, not `createApi`

- Status: **proposed — design exception awaiting the owner's decision** (#413 J10)
- Scope: `src/browser/entity-store.ts` (store), `src/features/entities.tsx` (`EntityScope`,
  `useEntityStore`), and their consumers: the post and job feeds, search results, detail pages,
  card actions and discussion scopes.
- Not in scope: `src/browser/project-store.ts`, which does use RTK Query (`createApi` with
  `fakeBaseQuery`) for single project reads, where the request/response model fits.

## Context

The review ruling for J10 asks for "per-tree, generation-scoped RTK Query state" for feeds and
details. The legacy client (`client/`) kept them in RTK Query endpoints. What client v2 has to
guarantee is wider than that legacy cache:

1. **Feed cursors.** A feed is one growing list of IDs plus an opaque cursor
   (`after`/`lastIdCursor`). Each page depends on the previous answer, one page may be in flight
   at a time, and a reset (publishing, a new sort, expiry) must ignore pages requested before it.
2. **Held appends.** A page requested on the list must still land after the list unmounts (the
   reader opened a detail page), in order, without duplicates, and without resurrecting a row
   deleted meanwhile.
3. **Warm Back.** Back to a list restores its rows, cursor and scroll position from memory with
   no refetch for five minutes after its last use (like the legacy RTK Query cache), and
   a vote, reply count or application made on the detail page is what the list shows.
4. **Visibility eviction.** A revoked or deleted entity is withheld from every feed, search result
   and detail snapshot in one operation. No list page or search result can bring it back (the
   API's job lists include hidden postings); only this viewer's own read requested after the
   revocation proves it again (#413 K5, J31). Deletions are permanent.
5. **Generation fencing.** The cache belongs to one session generation (an account, or a fresh
   login with the same UID) or the guest view, in one React tree. A late page, read or write of
   an ended generation must reach nothing, including the next account's cache (#413 J4, K1).
6. **Rebased optimistic writes.** A failed vote removes only its own change; reply counts and
   applications confirmed meanwhile stay (#413 K3).

## Decision

Use Redux Toolkit's `createSlice` and `configureStore` directly, one store per React tree and
session generation, created by `EntityScope` and passed down by context:

- State is normalised: `post` and `job` entries keyed by ID, each with its last server value
  (`base`), an observation stamp (`at`) and pending optimistic `layers`; `feeds` hold only IDs,
  cursor, status, epoch, order and scroll; `snapshots` hold per-resource read status; `hidden`
  holds tombstones (permanent for deletions, provable for revocations). Everything is
  serializable.
- Every change is a reducer action. Responses are stamped with the time they were **requested**,
  so a response never overwrites a newer write or a later withholding.
- Page requests belong to the store, not to the component (`loadMore`), which is what lets an
  append land after the list unmounts. One request per feed; the feed epoch fences resets.
- The store is bound to the session's `AbortSignal`; once it ends (or the store is disposed),
  every dispatch is dropped. `EntityScope` creates a new store for each generation and disposes
  the old one after its successor commits.

## Why not `createApi`

RTK Query is built around cache entries keyed by endpoint and arguments, each with its own
lifecycle. Each guarantee above cuts across those entries:

- **Cursors and held appends.** An infinite list in RTK Query is either one entry per page (the
  list is then a join of entries whose subscriptions end when the list unmounts, so a held page
  is dropped or refetched) or a single entry merged with `merge`/`serializeQueryArgs`/
  `forceRefetch`, or an `infiniteQuery`. All of these refetch or discard by entry, and none can
  order an in-flight page against a deletion or an eviction made later on another route. We
  would still need the tombstones and request stamps below, outside the API slice.
- **One entity, many lists.** A vote on a detail page must change the feed, search results and
  detail at once. With RTK Query that is an `updateQueryData` per entry that might hold the
  entity (or tag invalidation, which refetches and loses the warm list and scroll position).
  Normalised entities make that one write.
- **Eviction and proof.** Visibility needs "withhold everywhere, and admit only a read requested
  after the revocation". Tag invalidation refetches rather than withholds, and a refetched list
  would re-admit the hidden job. The rule orders every answer against revocations made
  elsewhere by its request time; with `createApi` that means extra reducers on each endpoint's
  `matchFulfilled` (reading `startedTimeStamp`) filtering every list entry against tombstones
  kept outside the API slice, which is this store's logic again.
- **Rebased rollback.** `updateQueryData` returns an `undo` that applies the inverse patches of
  the fields it touched, restoring their values from the moment of the optimistic write. A newer
  server value for the same field that arrived meanwhile is overwritten by that stale value, and
  each list entry holding the entity needs its own patch and undo. Layers over a server base
  remove only the failed change and keep everything confirmed since (#413 K3).
- **Generation fencing.** With `createApi` the generation has to travel in every endpoint's
  arguments and be checked in every `queryFn` and `onQueryStarted` (as `project-store.ts` does
  with its `scope` argument), and `resetApiState` has to be ordered against requests still in
  flight. A store per generation that drops every dispatch once its signal aborts fences all of
  it in one place.

In short, `createApi` would provide fetching and subscription bookkeeping, and we would rebuild
the ordering, tombstone, rebasing and fencing rules beside it. The slice store keeps those rules
in one reducer module, with the same toolkit (`@reduxjs/toolkit` 2.16.0) and serializable state.

## Consequences

- Fetch deduplication, retries and expiry are implemented by the store (`loadMore`, `read`,
  `acquire`) instead of coming from RTK Query. They are covered by the tests below.
- No RTK Query devtools or `providesTags`/`invalidatesTags` for these resources. Mutations update
  the store explicitly (`put`, `optimistic`, `adjust`, `remove`, `evict`, `admit`).
- `project-store.ts` keeps RTK Query, so the codebase uses both styles. A future API with
  normalised, visibility-filtered list endpoints (#471) could allow moving feeds to
  `infiniteQuery` and revisiting this decision.

## Guarantees and where they are tested

| Guarantee                                                                                                | Tests                                                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Held append lands after unmount, survivors in order, cursor kept, no duplicates, no resurrection         | `tests/entity-store.test.ts` "an append held past unmount lands with every survivor in order…"; browser: `tests/feed-continuity-browser.mjs` `continuityFlow` ("PASS J10 post feed", "PASS J10 jobs feed")                                                   |
| Automatic and manual paging with the previous cursor; one page in flight                                 | `continuityFlow` (asserts the page 2 and page 3 request bodies and a single in-flight append)                                                                                                                                                                |
| Warm Back: rows, cursor and scroll restored without a refetch; five-minute expiry; failed page retryable | `continuityFlow` ("warm feed is not refetched", scroll position); `tests/entity-store.test.ts` "an unused warm feed expires after five minutes; a failed page can be retried"                                                                                |
| Detail writes shown by lists (votes, reply counts, application status)                                   | `continuityFlow`; `tests/feed-continuity-browser.mjs` `searchFlow` ("PASS J11 search results")                                                                                                                                                               |
| Optimistic writes roll back on failure without undoing newer results; rebased rollback                   | `tests/entity-store.test.ts` "optimistic writes roll back…" and the four K3 tests; browser 409 rollback in `continuityFlow`                                                                                                                                  |
| One shared, retryable read per resource; missing or denied overrides stale data                          | `tests/entity-store.test.ts` "one shared, retryable read per resource…"; `tests/viewer-cache.test.tsx` J13 tests                                                                                                                                             |
| Eviction from every list until a later own read proves visibility; deletions permanent                   | `tests/entity-store.test.ts` "evict withholds a revoked entity from every list…"; `tests/visibility.test.tsx`; browser "PASS K5 revocation…" in `tests/architecture.mjs`                                                                                     |
| Generation fencing: an ended store ignores late pages, reads and writes                                  | `tests/entity-store.test.ts` "a store bound to a session generation ignores late pages, reads and writes once it ends"; `tests/viewer-cache.test.tsx` "a fresh same-UID login, an account switch and logout each start empty…"; `tests/k1-k2-fences.test.ts` |
| Per tree: two trees never share or dispose each other's store; Strict Mode remount keeps it              | `tests/viewer-cache.test.tsx` "two trees in one page each own their store…" and "Strict Mode's simulated remount keeps the store…"                                                                                                                           |

## Decision needed from the owner

Accept this as the explicit design exception to the J10 wording ("RTK Query state"), or require
a migration to `createApi`/`infiniteQuery` that keeps every guarantee in the table above. The
store has not been migrated pending that decision.

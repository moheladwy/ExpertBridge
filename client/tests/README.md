Run `npm run test:profile-history` and `npm run test:notifications` after `npm ci` (Node 22.15+).

These tests use Node's test runner and the existing TypeScript compiler, with no
additional test dependencies. The loader transpiles TS/TSX, resolves client aliases,
replaces API configuration and token management, and stubs authentication and the
unrelated profile-edit/hiring modals. It does not load Vite environment files or
initialize Firebase. Every HTTP response is synthetic; no credentials are used.

Coverage includes the real RTK Query store and infinite endpoints, mutation cache
refreshes, rendered pagination controls, and server-rendered integration of both
profile pages and comment cards. Page wiring checks guard selected-tab mounting.
This does not replace an interactive browser/authentication test.

Notification tests exercise the real RTK Query store and synthetic HTTP/SignalR responses for explicit per-item and bulk reads, optimistic rollback, unread preservation on fetch, stale refetch merging, and hub arrivals.

Before implementation, both page wiring checks failed on the eager legacy hooks;
the legacy endpoint characterization confirmed unbounded posts and comments URLs.
The old endpoints remain available for existing callers.

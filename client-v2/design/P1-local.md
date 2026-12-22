# W1 · Architecture proof — local only

**Host decision: open.** See the [isolated TLS and rollback rehearsal](P1-hosting.md) for the container candidate and known dynamic 404 limitation. There is no cutover, redirect, hosting adapter, production credential or release authorization in this change. Do not promote the test build. The working product uses the Next 16.5.3 App Router, React 19.3.1 and Tailwind 4.3.5. Firebase App and Auth are pinned separately to avoid importing unrelated Firestore and gRPC packages. The lockfile targets Node 22.24.0 and npm 10.9.4.

## Reproduce from a checkout

From `client-v2/`, with Node, .NET SDK 10 and FFmpeg with libvpx available:

```sh
npm ci --engine-strict
npx playwright install --with-deps chromium --only-shell
npm run typecheck
npm run lint
npm test
npm run test:boundaries
W1_SCREENSHOTS=test-results/w1 npm run test:e2e
npm run test:loopback
```

Run without a dev server. The boundary test scans the product source imports and builds a temporary negative Next project; a client import of a server-only module must fail. `test:e2e` **replaces .next** with a production-mode build containing public demo settings. It checks generated server/browser JS for known fixture markers and starts Next and a controlled HTTP API on loopback ports 3471 and 3472. It drives Chromium using the real SDKs with synthetic endpoint responses. Run the separate gallery checks in the README. Never use these commands to create a deploy artifact. Rebuild with the target settings instead.

`test:loopback` uses port 3478, links the repository’s actual ASP.NET Core messaging and notifications hub sources into an isolated .NET test host, and loads the client transports into Chromium. No production service is started. Identity, profile resolution, persistence, object URLs and storage are **test doubles**. The host delays joining groups. Chat waits for `MessagingReady`; inbox awaits the existing `GetConnectionId` RPC on each connection before the recovery read, using the fact that the hub finishes `OnConnectedAsync` before processing invocations. Events are buffered during sync. The test closes two live WebSockets, requires two new sockets, sends inside and after the gap, checks both channels, then verifies logout cleanup. Fallback to polling alone cannot pass. Storage is separate from project chat. PNG and WebM bytes are generated locally, written through the upload transport, fetched, decoded or played, then removed and checked for 404. This does not prove a real S3 signature, allowed response headers or CORS.

## Proof route contract

| Route / design inventory | What the local proof covers | Still needs external verification or later feature work |
| --- | --- | --- |
| C04 `/posts/:postId` | Anonymous no-store API reads; same request-local result for HTML and metadata; allowlisted post and nested replies; canonical link, copy and visible JS-off content. Invalid IDs and removals during either read return 404. Denial, throttling and outages use non-indexed recovery UI, not fake 404s. | Verify moderation with actual records, crawler and history behavior on the selected host. No private attachment URLs, author tools or write controls are exposed by this guest slice. Voting/reply authoring, media and full feed integration belong to the later community work. |
| C21 `/my-jobs/:jobId` | Generic noindex document. Email/Google entry; no project before auth/profile. Per-generation RTK Query store; server result plus participant check. Chat uses `ChatId`, validates the active room, deduplicates by ID, reconciles uncertain delivery without replay and clears state on session changes. | Real Google popup and Firebase verification, API grants, two simultaneous participants, outsider, same-UID replacement and mixed old/new tabs on the approved origin. Delivery and approval actions remain W4. |

`Client-route-index.csv`, `States.csv`, `Actions.csv` and `Journeys.csv` are the design references, not proof of product coverage. The header only links implemented local sections. `/posts/create` is reserved and never treated as a post identifier. Unknown URLs do not fall through to the legacy SPA. `/health` is liveness, not API readiness.

## Configuration and remaining decisions

- `SITE_ORIGIN` and `SERVER_API_URL` are runtime, server-only bare origins. Never derive them from incoming headers. `NEXT_PUBLIC_API_URL` is the browser origin of the API, not a path. HTTPS except loopback. `NEXT_PUBLIC_FIREBASE_*` are public web app settings, compiled into the build. `AUTH_DOMAIN` is a hostname without scheme. Do not supply service accounts or tokens. Rebuild when changing any browser value.
- Firebase manages its own persistence under the `expertbridge-v2` app name. v2 does not import, clear or write old drafts. The session, credentials, private messages and RTK Query cache are not persisted by the app. A page hide suspends private work and discards the in-memory composer; restoration must resolve access again. The only shared presentation preference is `span.theme`. No automatic migration or continuity of old private drafts is claimed.
- Source baseline: main `a02359207ef5623c2d0300efaea5ae3504338d91`; unchanged Vite tree `ef960888e6fc13dd4278d7ab112f0592099ae4fc`, router blob `5250034cc3e78447ce4748239098cfdf67478f92`, lockfile blob `996d5717563c57f733e70dcfb2e81d257a0769f5`. This is a source reference, not a deploy backup or performance baseline.
- W1 cannot exit until there is an isolated Firebase project and API, approved browser origin, storage PUT/GET and cleanup contract, stable staging hosts, fixture participants and outsider. Authorize the specific Firebase domain and CORS origins, including both hubs. Verify real media headers/expiry, recovery and positive delivery after reconnect. Record staging evidence, performance baseline, timed Vite → Next → Vite restore, cost and a host decision before W2. Keep the existing Netlify origin as the first candidate; do not repoint production. No staging result is inferred from local tests.

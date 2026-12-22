# P3 release readiness (#413)

> **Outcome (2026-12-22):** released. Production is the self-hosted container at
> https://expertbridge-web.aladawy.duckdns.org (API on the same origin under `/api`); the Netlify
> site used for the cutover was deleted. See `docs/RELEASE.md`.

Status: **changes requested** (third ruling, on `875e9bc2`: L1–L8 and the J29 release gaps);
re-verification pending. The production host is **not approved** (`design/P1-hosting.md`). The
owner's next step is a draft on a **new Netlify project with its own domain**, against the
isolated staging API, staging Firebase and staging storage, leaving the existing `expert-bridge`
site untouched (`docs/RELEASE.md` §5). Owner and release authority:
repository owner (@moheladwy). Rollback window: 21 days. Performance bar set by the owner: the new
client must clearly outperform the legacy client and be less buggy.

## 1. Scope delivered

- All 27 named routes plus the not-found page (C01–C28) are served by `client-v2/`, built on the
  #462 Span components. `client/` and `server/` are unchanged on this branch.
- Legacy parity audit: every RTK Query query and mutation used by `client/src/views` has a v2
  equivalent (comments, replies to comments, votes on posts/jobs/comments, owner edit/delete,
  media on posts/jobs/comments, discovery panels, offers, applications, project lifecycle, chat,
  notifications, profiles, search, onboarding).
- Pre-existing backend defects found during the migration that also affect the legacy client are
  tracked separately: #467 (offers require a GUID area), #468 (anonymous endpoints expose email and
  phone; v2 drops them in its projections), #469 (job comment notification links).

## 2. Verification

| Gate              | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean checkout    | Fresh clone, `npm ci --engine-strict`, typecheck, lint, unit (89), contracts (2), boundaries, browser flows (22 groups), visual (9), loopback hubs/media (3), hosting front-door proof. See `docs/RELEASE.md` §1.                                                                                                                                                                                                                                                 |
| CI on PR #470     | Client v2 workflows (Span gallery, Next routes and SignalR, offline TLS restore), CodeQL (all languages) and the Netlify check pass.                                                                                                                                                                                                                                                                                                                              |
| Code scanning     | CodeQL: 0 open alerts (3 `js/bad-tag-filter` fixed). Codacy: 190 → 1; the remaining item is a Semgrep SSRF pattern on the single server-side reader whose target is a fixed API path on the configured origin with a GUID-validated id (false positive; needs dismissal in Codacy by the owner).                                                                                                                                                                  |
| Connected staging | Isolated stack (own Firebase project `expertbridge-stg-413`, API, database, storage): per-wave real flows W2–W6 (sign-up/verification/onboarding, posts, jobs/applications/hire/project lifecycle, profiles/search, comments/votes/deletes, live notifications, 404). Final candidate `78f3d165`: W4, W5 and W6 connected checks pass; one W4 run right after a container restart timed out waiting for the hirer approval button and the next three runs passed. |
| Restore           | `tests/hosting/clean-proof.sh`: Vite → Next → Vite behind a TLS front door with byte verification on every release candidate; P1 Netlify deploy switch rehearsed on the staging site.                                                                                                                                                                                                                                                                             |
| Accessibility     | axe audits inside every browser flow and at seven widths in both themes for C01, C02, C04, C07, C15, C21–C25; keyboard/focus checks in the Span visual suite.                                                                                                                                                                                                                                                                                                     |

Counts above are from `75c3050c`. Stream B of the J fixes (J2, J3, J23, J29, J31) measured unit 104,
contracts 2, browser groups 27 and loopback 3 on its branch; re-measure on the merged candidate.

### Release path (J29)

| Check | Evidence |
| --- | --- |
| Runnable Netlify configuration | `client-v2/netlify.toml` (base `client-v2`, `@netlify/plugin-nextjs` 5.16.13 pinned, Node 22.24.0, npm 10.9.4, `EB_RELEASE_BUILD=1`, immutable `/_next/static/*`, no SPA fallback). `tests/release-config.test.ts` keeps it, the `Dockerfile`, `.env.example` and `docs/RELEASE.md` aligned with every compiled setting. |
| Offline `netlify build` of that file (netlify-cli 27.31.0, clean clone, demo settings) | Pass: "Using Next.js Runtime - v5.16.13"; server handler function and the proxy's node-middleware edge function packaged. Without `NEXT_PUBLIC_MEDIA_MAX_SIZE` the same build fails in `next.config.ts` with the missing setting named. |
| Build/runtime separation on the adapter (`tests/hosting/netlify-rehearse.mjs`) | `netlify build --offline` passes with no `SERVER_API_URL` or `SITE_ORIGIN` in the environment. `netlify serve --offline` builds again in the same process with the runtime values present, so separation is checked on the artifact: no file in `.next`, `.netlify/static`, `.netlify/functions-internal` or `.netlify/edge-functions` contains a runtime value (control: the build-time browser API origin is found), while the server function renders from the runtime `SERVER_API_URL` (the compiled browser API is a different, closed port), the canonical link carries the runtime `SITE_ORIGIN`, and the proxy edge function answers 429 from its own runtime read. netlify-cli 27.31.0 is installed from `tests/hosting/netlify-cli/package-lock.json` in CI and the rehearsal refuses any other version. |
| Offline `netlify serve` of that build (`tests/hosting/netlify-rehearse.mjs`) | Runtime-only `SERVER_API_URL` reached the server function (landing showcase); `X-Robots-Tag` equals the robots meta on `/`, a post, `/login`, `/search/u`, `/AboutUs`; exact client statuses 404 (missing), 429 with `Retry-After` (throttled) and 503 (unavailable) from the proxy; the function's 403 for denied visibility is asserted in the CLI log because netlify-cli 27.31.0 rewrites a function 403 or 404 to its own 404 after probing static fallbacks (`dist/utils/proxy.js`), so the client-visible 403 is an owner-required draft check (`docs/RELEASE.md`); `/aboutus` → 307 `/AboutUs` through the edge function; hashed assets `immutable`; no SPA fallback. Release builds now refuse loopback, private and reserved API/media origins; the rehearsals set `EB_FIXTURE_BUILD=1` explicitly. |
| Media against the API's signer | `tests/loopback`: the server's `S3Service.cs` and AWSSDK.S3 4.0.24.1 presign; a SigV4 check accepts the exact deployed values and refuses the old `104857600` max-size and a different cache policy (403); image decodes and WebM advances. `tests/media-browser.mjs` drives the built picker for posts, replies, jobs and job questions. |
| Not rehearsed | Anything on Netlify's infrastructure. Owner-gated proofs on the new draft project (`docs/RELEASE.md` §6): the client-visible 403, hydration (#418, custom domain and `*.netlify.app`), hosted media against staging storage, paired cold/warm timings, and the deployed restore. Any deploy, restore or log-in on the production site waits for host approval (`docs/RELEASE.md` §7). |

## 3. Performance (legacy Vite → client-v2)

Same isolated API and data, guest documents, mobile profile 390×844 @3×, 4× CPU slowdown, 150 ms
RTT / 1.6 Mbps down / 750 kbps up, cold cache. Seven interleaved paired runs per route (order
alternates each run); medians. Raw and summary data: `P3-performance.json`; harness:
`P3-performance.mjs` (run from `client-v2/`). FCP/LCP/TBT/TTFB in ms, JS in KB transferred.

| Route                  | FCP         | LCP          | TBT        | CLS       | JS         | TTFB      |
| ---------------------- | ----------- | ------------ | ---------- | --------- | ---------- | --------- |
| Landing `/`            | 8376 → 1176 | 11364 → 1176 | 760 → 586  | 0.215 → 0 | 1251 → 375 | 154 → 156 |
| Feed `/home`           | 7956 → 852  | 18656 → 852  | 748 → 614  | 0 → 0     | 1269 → 363 | 154 → 158 |
| Post `/posts/:id`      | 7528 → 1320 | 9336 → 1320  | 1277 → 710 | 0 → 0     | 1275 → 368 | 156 → 370 |
| Jobs `/jobs`           | 7764 → 1272 | 9248 → 1272  | 861 → 589  | 0 → 0     | 1265 → 367 | 155 → 161 |
| Job `/job/:id`         | 7624 → 1328 | 10108 → 1328 | 919 → 527  | 0 → 0.024 | 1277 → 373 | 157 → 243 |
| Profile `/profile/:id` | 7808 → 1184 | 9200 → 3432  | 1002 → 935 | 0 → 0     | 1270 → 364 | 155 → 161 |
| Search `/search/u`     | 8104 → 868  | 8744 → 2308  | 983 → 540  | 0.017 → 0 | 1254 → 359 | 161 → 160 |

Largest contentful paint is 2.7×–22× faster on every route, JavaScript is about 71% smaller,
main-thread blocking is lower everywhere, and layout shift stays within the "good" 0.1 limit (0 on
six routes). Post and job documents have a higher TTFB because they are rendered on the server with
their public content (visible without JavaScript and to crawlers); the legacy client returns an
empty shell and fetches afterwards. Fixes made during this review: reserved layout space for
browser-loaded lists, `next/font` with metric-matched fallbacks, and one shared showcase read per
process.

The runs above predate J23, K5 and L1: `/` and `/home` were incremental static pages then and now
render per request (the anonymous showcase reads use runtime settings, and regeneration had failed
with a static-to-dynamic error). Every showcased job costs one visibility read per render, and the
showcase streams in after the document, so neither page waits for those reads; `/home`'s side
column reads only the job feed. In the browser, a list shows a page of about one viewport (10
rows) and proves only those plus a lookahead of 5, in order, through one queue: at most four
checks at once, main lists before side panels, a finished or superseded attempt cancels its
queued checks, and a 429 or 503 pauses every check for its `Retry-After` (60 s, the API's own
value, when the browser cannot read the header). "Show more" (or reaching the end) reveals the
next page up to the API's 100. A router-cache restoration of a document or showcase row, and every
new search, filter or retry, is proven again; unconfirmed rows stay hidden with a retry, and no
list claims to be complete while a check failed.

Paired cold/warm measurements of that path (local production fixture build, fixture API with
40 ms latency per read and the API's anonymous budget of 30 reads per 30 s per client, then 429 +
`Retry-After: 60` readable by the browser; desktop Chromium, no throttling; warm = the same
browser context loading the route again with its HTTP cache; mean of two runs; the harness is a
scratch script named in the stream V report, not committed). First card = navigation start to the
first useful card; API reads and checks are the browser's reads; KB is everything the page
transferred.

| Route | Visit | Headers | First card | Cards | API reads | Checks | 429s | Server reads | KB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `/` | cold / warm | 121 / 102 ms | 783 / 501 ms | 2 / 2 | 0 / 0 | 0 / 0 | 0 / 0 | 8 / 8 | 395 / 394 |
| `/home` | cold / warm | 47 / 49 ms | 1043 / 570 ms | 10 / 10 | 4 / 4 | 0 / 0 | 0 / 0 | 19 / 19 | 396 / 393 |
| `/jobs` | cold / warm | 49 / 27 ms | 1070 / 965 ms | 10 / 10 | 14 / 14 | 10 / 10 | 0 / 0 | 10 / 10 | 419 / 421 |
| `/search/jobs?query=full` (100 jobs) | cold / warm | 25 / 37 ms | 975 / 1791 ms | 10 / 10 | 16 / 16 | 15 / 13 | 0 / 2 | 10 / 10 | 429 / 429 |

Server reads are every anonymous API read the Next server made during the visit, including the
renders of routes the page prefetched. The warm search visit is the same client's second search
inside one 30-second window: its 31st and 32nd reads were throttled, the queue paused, and the 10
shown rows still came from the checks already answered. For comparison, the judge's run of the
same 100-result search at `875e9bc2` sent 100 browser checks at once and ended with 28 cards and
72 hidden (`judge3-scratch/budget.log`); the fix sends 15 and shows the first 10, then pages on demand, and
the browser regression `tests/visibility-browser.mjs` reaches all 100, in order, under the same
budget scaled to a 3-second window without a check inside any `Retry-After`. With a 600 ms
visibility read on the server, `/` sent its headers after 686 ms at `875e9bc2` and after 49 ms
now (judge `surfaces.cjs` rerun). Re-measure `/`, `/home`, `/jobs` and job search on the chosen host
before cutover; on Netlify the first two run in the server function instead of being served from
the CDN. Batch visibility or filtered lists in the API (#471) would remove the per-row checks.

## 4. Open items before P4

1. Owner dismisses the last Codacy finding (or approves an admin merge) and approves PR #470.
2. **Draft on a new Netlify project** with its own domain (`docs/RELEASE.md` §5): staging API
   behind an exact-host HTTPS gateway, staging Firebase `expertbridge-stg-413` with the draft
   domain authorized, staging storage with CORS for the draft origin, the §2 draft settings, and
   no Git continuous deployment. The existing `expert-bridge` site is not locked, reconfigured or
   deployed to. Tear the draft down afterwards (§5.5).
3. **Owner-gated proofs** on that draft (`docs/RELEASE.md` §6): the client-visible 403, hydration
   without React error #418, hosted media upload and playback, paired cold/warm timings of `/`,
   `/home`, `/jobs` and job search, and the deployed restore (Vite → v2 → Vite on the draft
   project).
4. **Host and domain approval** for production (`design/P1-hosting.md`), then production settings
   (API CORS, Firebase authorized domains and storage CORS for the production origin; the
   §2 production values, media values equal to the API's `AwsS3__CacheControl` and
   `AwsS3__MaxFileSize`) and the cutover window. Only then the production cutover and restore
   procedure (`docs/RELEASE.md` §7–§8).
5. Search indexing stays off (`noindex` on every route) until the owner approves it per route.
6. Backend: apply public visibility to job detail, feed, search and discovery reads. Until then
   client v2 spends one anonymous comment read per job card to prove each job is public.
7. Viewer cache design exception (#413 J10): the owner accepts or rejects
   `docs/adr/0001-viewer-cache.md` (per-tree Redux Toolkit slice store instead of `createApi`).

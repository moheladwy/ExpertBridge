# Client v2 release runbook (#413)

This covers a clean checkout, configuration, fixtures, CI troubleshooting, the production deploy and
the restore.

**Target (proposed, not yet approved by the owner):** the existing Netlify site `expert-bridge`,
keeping the production origin `https://expert-bridge.netlify.app`, built from
[`client-v2/netlify.toml`](../netlify.toml) with `@netlify/plugin-nextjs` 5.16.13 (pinned in
`package.json`). The legacy Vite deploy and `client/netlify.toml` stay restorable for the whole
rollback window (21 days). `design/P1-hosting.md` records the earlier container decision and the
open questions; nothing is deployed until the owner confirms the host. `client/` and the backend
are never changed to reverse a frontend release.

## 1. Clean checkout

Requirements: Linux (checkout symlinks), Node 22.24.0 and npm 10.9.4 (`.nvmrc`, `engines`), Docker
for the container proof, .NET 10 SDK for the loopback hub/media check, `ffmpeg` for the media
fixtures, and netlify-cli (27.31.0 rehearsed) for the Netlify rehearsal.

```sh
git clone https://github.com/moheladwy/ExpertBridge.git && cd ExpertBridge/client-v2
npm ci --engine-strict
npx playwright install --with-deps chromium --only-shell
npm run typecheck          # next typegen (app + gallery) and tsc
npm run lint               # eslint, zero warnings
npm test                   # unit/component/contract tests (node:test + tsx)
npm run test:contracts     # Span handoff ↔ Figma variant contract
npm run test:boundaries    # server-only / client import isolation
npm run test:e2e           # production build + fixture API + every route flow
npm run gallery:build && npm run test:visual
npm run test:loopback      # real SignalR hubs; the API's own S3Service presigner + SigV4-checked PUT
NETLIFY_CLI=netlify node tests/hosting/netlify-rehearse.mjs   # the Netlify artifact, offline
bash tests/hosting/clean-proof.sh   # container candidate: Vite → Next → Vite behind a TLS front door
```

Stop any `next dev`/`next start` on 3413, 3471, 3472, 3478, 3495 or 3496 first; the suites start
their own servers on loopback. Run the Netlify rehearsal from a regular clone (not a `git worktree`:
netlify-cli resolves `base = "client-v2"` from the repository root).

## 2. Configuration

Nothing secret belongs here: Firebase web keys are public identifiers, and no admin key, token or
cookie is ever configured. Origins are bare (no `/api`, no trailing slash).

| Variable | When | Used by | Production value |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | build | browser API and SignalR hubs | public API origin (must be in API CORS) |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_APP_ID` | build | browser sign-in | production Firebase web app (`expert-bridge.firebaseapp.com`) |
| `NEXT_PUBLIC_MEDIA_ORIGIN` | build | presigned upload and readback | storage origin in presigned URLs (HTTPS) |
| `NEXT_PUBLIC_MEDIA_CACHE_CONTROL` | build | signed `Cache-Control` and `x-amz-meta-cache-control` | exactly the API's `AwsS3__CacheControl` (currently `public,max-age=31536000`) |
| `NEXT_PUBLIC_MEDIA_MAX_SIZE` | build | signed `x-amz-meta-max-size` | exactly the API's `AwsS3__MaxFileSize` (currently `157286400`) |
| `EB_RELEASE_BUILD=1` | build | `next.config.ts` release gate | set by `netlify.toml` and the `Dockerfile` |
| `EB_FIXTURE_BUILD=1` | build | relaxes only the origin rule of the gate | **never in production**; set only by the offline rehearsals (`tests/hosting/netlify-rehearse.mjs`, `tests/hosting/clean-proof.sh`) |
| `SERVER_API_URL` | runtime | server rendering of public documents | API origin reachable from the server function |
| `SITE_ORIGIN` | runtime | canonical links and metadata | `https://expert-bridge.netlify.app` |

- On Netlify, set all of them in the site's environment variables; build-time values are inlined
  into JavaScript, runtime values are read by the server function on each request. Nothing needs
  `SERVER_API_URL` at build time: `/` and `/home` render per request.
- `EB_RELEASE_BUILD=1` fails the build, listing every missing or malformed value, instead of
  shipping a client whose uploads cannot work. `NEXT_PUBLIC_API_URL` and
  `NEXT_PUBLIC_MEDIA_ORIGIN` must be HTTPS origins on public host names: loopback, private and
  link-local addresses and reserved names (`localhost`, `.local`, `.test`, `.example`, `.invalid`,
  `example.com`) fail the gate. Only an explicit fixture build (`EB_FIXTURE_BUILD=1`, which prints
  a warning) accepts them, and such an artifact is never deployed. The two media values are signed into every upload
  URL by `S3Service` (`server/ExpertBridge.Application/Services/S3Service.cs`); a different value is
  an S3 `403 SignatureDoesNotMatch`. Change them together with the API settings. The local upload
  limit is separate: the smaller of the presign validator's 100 MiB and the signed maximum.
- Builds without the media settings (local development, test builds) show "Attachments are
  unavailable: media storage is not configured for this build" instead of hiding the picker.
- Build once per environment; never reuse a staging artifact in production. Before cutover confirm:
  the API CORS list contains the site origin, the Firebase authorized domains contain it, and the
  storage CORS allows `PUT` (with the signed headers) and `GET` from it.

### Search indexing

Every route is `noindex` until the owner approves public indexing. `src/contracts/robots.ts` is the
single policy: the `X-Robots-Tag` header (`next.config.ts`) and each page's robots meta say the
same thing (`noindex, nofollow`, or `noindex, follow` for sign-in, sign-up, verification and
search). Enabling indexing for public documents is a separate, owner-approved change to that file,
the layout metadata and the browser assertions in `tests/architecture.mjs`; staging and private
routes stay `noindex`.

### Public document statuses

| Outcome of the anonymous read and its visibility check | Status | Decided in | Body |
| --- | --- | --- | --- |
| Visible | 200 | render | the document |
| Missing, hidden or malformed ID | 404 | render | not-found page |
| Denied (401/403) | 403 | render | `src/app/forbidden.tsx` |
| Throttled (429) | 429, with the API's `Retry-After` when it sent a valid one | `src/proxy.ts` | self-contained status page with a retry link |
| Unreachable, timed out or 5xx | 503 (`Retry-After` passed on from an API 503) | `src/proxy.ts` | same |
| Unreadable answer | 502 | `src/proxy.ts` | same |

A render can only send 401/403/404, so the proxy reads a public post, job or profile document
first (`src/server/public-content/document-status.ts`) and answers throttling and outages itself,
for document and Flight requests alike. Otherwise it hands its read to the render through a
per-process store (`handoff.ts`), so a document is still read once per resource. A render that
runs without that read (a host that runs the proxy in another process, or a read that fails only
on the second attempt) keeps the earlier fallback: the route's "unavailable" view with status 500.
No branch renders the document, its metadata or its Flight payload, and every response is
`no-store` and `noindex`. A post or job is rendered only after its comment read (which applies
hidden/banned/deleted visibility) also succeeds.

### Public visibility in the browser (#413 K5)

The API's job detail, feed, search and discovery reads return postings that public visibility
hides; only the comment reads apply it. `src/browser/visibility.ts` with `src/features/visibility.tsx`
is the one gate for every list (jobs and post feeds, job and post search, discovery panels) and for
restored detail documents. An item is shown only after an anonymous comment read that started
after the surface mounted. Fresh post list reads count as proof because every post read applies
visibility; job lists never do. A detail document carries a one-time token: its first mount is the
server's fresh proof, but a router-cache restoration (soft Back or forward) withholds the body,
title, description and Open Graph tags until it is proven again. The server showcase (landing page
and community side column) checks each job the same way and keeps nothing between requests.

## 3. Fixtures

- Unit and browser suites need no network: `tests/architecture.mjs` starts a fixture API on 3472
  that both Next (server) and the browser reach, and Playwright routes Firebase Identity Toolkit,
  SignalR and the storage origin. Fixture identifiers live at the top of `tests/architecture.mjs`.
- Media: `tests/media-browser.mjs` drives the real picker against a storage fake that enforces the
  signed values; `tests/loopback` presigns with the API's own `S3Service` and AWSSDK.S3 4.0.24.1
  and verifies the SigV4 signature of every PUT.
- Connected checks use the isolated staging stack only (own Firebase project `expertbridge-stg-413`,
  database, storage and API). Never point a fixture or test account at production.

## 4. CI troubleshooting

Workflow: `.github/workflows/span-gallery.yml` (runs on pull requests to `main`/`testing`): Span
gallery, container front door, Netlify artifact (offline build and serve of `netlify.toml` with
netlify-cli 27.31.0 and Deno 2.9.9), and Next routes with SignalR, media and loopback.

| Symptom | Cause and fix |
| --- | --- |
| `EADDRINUSE 127.0.0.1:3471/3472/3413/3478` | A previous server is still running; stop it. |
| `Release build configuration is incomplete` | A release build (`EB_RELEASE_BUILD=1`) is missing a §2 value; set it, do not unset the gate. |
| A flow waits for a disabled control | Session restore is slower on runners; wait for the enabled role (`disabled: false`), not for visibility. |
| Prefetch requests never finish | Routes not built return streamed 404s; browser suites use `waitUntil: "load"`, never `networkidle`. |
| Prettier rewrites `src/design-system/tokens.css` | Generated file; do not format it (`git checkout` it after `prettier --write`). |
| Visual test font count changes | Fonts come from `src/design-system/fonts.ts` (next/font); Arabic must stay in the body stack. |
| Hosting proof request-count mismatch | Every landing page and community side column reads both feeds and checks each showcased job; nothing is cached between requests (#413 K5). |
| `must be a public HTTPS host, not loopback, private or reserved` | A release build points at a local or reserved origin. Use the deployed origin; only the offline rehearsals set `EB_FIXTURE_BUILD=1`. |
| `netlify build`: `Base directory does not exist: …/client-v2/client-v2` | Run from a regular clone; a `git worktree` makes netlify-cli treat `client-v2` as the repository root. |

## 5. Production deploy (owner-approved host and window only)

1. **Freeze**: lock auto-publishing on `expert-bridge` (Netlify → Deploys → *Lock to stop
   auto publishing*) so a push to `main` cannot replace either artifact during the window.
2. **Pin the rollback**: record the current published Vite deploy ID and its age; confirm it is
   inside retention for the full 21-day window plus margin. Archive its files with checksums
   (`netlify api getDeploy` + download, or rebuild from the recorded commit) as an ID-independent
   fallback.
3. **Configure**: set the §2 variables on the site; switch the site's base directory from `client`
   to `client-v2` so `client-v2/netlify.toml` applies (record the old value for the restore).
4. **Build** v2 from the reviewed, tagged commit in a clean clone:
   `cd client-v2 && npm ci --engine-strict && netlify build` (the release gate runs inside).
5. **Draft deploy** without publishing, from that build (verified on CLI 27.31.0; `--build` and
   `--dir .next` upload no server function):
   `netlify deploy --site <id> --no-build --dir .netlify/static --functions .netlify/functions-internal`
   (no `--prod`). Record the deploy ID.
6. **Verify the draft URL** (the deployed-artifact proof listed under owner-required steps): guest
   landing, feed, post, job, profile and search documents (status, canonical, `X-Robots-Tag` equal
   to the robots meta, no private fields), a real 404, a denied document's 403 as the client sees
   it (the offline CLI cannot show it), `/aboutus` → `/AboutUs`, sign-in, a read-only member view,
   hub connection, hydration without React error #418 (staging saw an injected comment on
   `*.netlify.app`; see `design/P1-hosting.md`), and a media readback. No writes against
   production during verification.
7. **Publish** with `restoreSiteDeploy(site, nextDeployId)`; confirm the published ID and the build
   ID in the served HTML, then repeat the read-only smoke on the production origin.
8. **Observe** for 21 days: availability, 5xx, auth failures, hub reconnects, denied/missing
   outcomes and Web Vitals. Keep auto-publishing locked.

## Owner-required steps

Nothing in this list can be done or proven by an agent or by CI. Each needs the repository owner
(@moheladwy), and nothing is deployed until all of them are recorded on #413.

1. **Host and domain approval.** Confirm the host (the proposed Netlify site `expert-bridge`, or the
   container in `design/P1-hosting.md`) and the production domain, approve switching the site's
   base directory from `client` to `client-v2`, and approve the cutover window.
2. **Production settings.** Enter the §2 values on the site (the media values must equal the API's
   `AwsS3__CacheControl` and `AwsS3__MaxFileSize`), and confirm the API CORS list, Firebase
   authorized domains and storage CORS include the production origin.
3. **Draft deploy.** Run §5 steps 1–5 with the owner's Netlify access: lock auto-publishing, pin
   and archive the Vite deploy, build from the reviewed tag and upload an unpublished draft.
4. **Deployed-artifact proof.** On the draft URL, run §5 step 6 and record the results on #413:
   exact statuses as the client sees them (200, 404, **403**, 429 with `Retry-After`, 503), robots
   headers equal to the meta, runtime settings reaching the server function, signed media upload
   and playback, hydration without #418, cold-start timings for `/` and `/home`, and the restore
   (§6) rehearsed against that draft. The offline rehearsal cannot show the client-visible 403:
   netlify-cli 27.31.0 turns every function 403 into its own 404 after probing static fallbacks
   (`dist/utils/proxy.js`), so `tests/hosting/netlify-rehearse.mjs` asserts the function's 403
   and leaves this check to the draft.
5. **Publish and observe**, per §5 steps 7–8, only after items 1–4 are signed off.

## 6. Restore

Trigger: any isolation fault (another user's data, token or draft), sign-in or payment-path failure,
or a regression above the agreed thresholds.

1. Keep auto-publishing locked. `restoreSiteDeploy(site, viteDeployId)`.
2. If that deploy is gone, publish the archived Vite files with the recorded headers/redirects
   (`client/netlify.toml`) to the same site.
3. Switch the base directory back to `client` so later builds produce the Vite client again.
4. Confirm the restored build in a fresh and an already-open browser: deep links, sign-in, API calls.
5. Record elapsed time and the cause; resume only after a fix and a new approval.

Rehearsed: the Netlify artifact from this `netlify.toml`, offline (`tests/hosting/netlify-rehearse.mjs`:
runtime settings, exact 404/429/503 statuses and the function's 403, robots, proxy redirect,
immutable assets; evidence in
`design/P3-release.md`); the release gate failing a build without a media value; the staging
Netlify deploy switch (P1); and the container front-door switch in `tests/hosting/clean-proof.sh`.
Not rehearsed: a deploy or restore on the production site itself.

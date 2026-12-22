# Client v2 release runbook (#413)

This covers a clean checkout, configuration, fixtures, CI troubleshooting, the draft deployment,
the production cutover and the restore.

> **Current production (2026-12-22):** the client runs as the standalone Node container
> (`Dockerfile`) on the API server, at **https://expertbridge.aladawy.duckdns.org**. Caddy sends
> `/api/*`, `/health`, `/alive` and `/metrics` on that host to the API and everything else to the
> client, so the browser calls the API on the same origin. Firebase Auth (`expert-bridge`) lists
> that domain as authorized. The Netlify site `expert-bridge` (`expert-bridge.netlify.app`) was
> briefly used for the cutover and has been **deleted**; the Netlify sections below are kept as
> the record of how the release was proven, not as the current procedure. Build and roll steps for
> the server live with the deployment stack (`expertbridge/CLAUDE.md` in the homelab repo):
> build `client-v2/Dockerfile` with the `NEXT_PUBLIC_*` arguments from §2 and
> `NEXT_PUBLIC_API_URL=https://expertbridge.aladawy.duckdns.org`, run it with
> `SERVER_API_URL=https://expertbridge.aladawy.duckdns.org` and
> `SITE_ORIGIN=https://expertbridge.aladawy.duckdns.org`, and roll back by starting the previous
> image tag.

**Status (owner decision, 2026-12-21):** the production host is **not approved**. The next step
is a **draft on a new Netlify project with its own domain** (§5). The draft uses the isolated
staging API, the staging Firebase project with the draft domain as an authorized domain, and
staging storage. The existing Netlify site `expert-bridge` (production, `client/`, Vite) is not
touched by the draft: no lock, no base-directory change, no environment change and no deploy.
The production cutover (§7) is a separate step that needs the owner's host, domain and window
approval; `design/P1-hosting.md` records the candidates. `client/` and the backend are never
changed to reverse a frontend release.

Both the draft and any later production site are built from
[`client-v2/netlify.toml`](../netlify.toml) with `@netlify/plugin-nextjs` 5.16.13 (pinned in
`package.json`).

## 1. Clean checkout

Requirements: Linux (checkout symlinks), Node 22.24.0 and npm 10.9.4 (`.nvmrc`, `engines`), Docker
for the container proof, .NET 10 SDK for the loopback hub/media check, `ffmpeg` for the media
fixtures, Deno 2.9.9 for the Netlify edge functions, and netlify-cli 27.31.0 installed from its
lockfile (`tests/hosting/netlify-cli/package-lock.json`) for the Netlify rehearsal and the draft.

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
# netlify-cli outside the app tree (its node_modules must not join the typecheck):
mkdir -p ~/.cache/eb-netlify-cli && cp tests/hosting/netlify-cli/package*.json ~/.cache/eb-netlify-cli/
npm ci --prefix ~/.cache/eb-netlify-cli
NETLIFY_CLI=~/.cache/eb-netlify-cli/node_modules/.bin/netlify node tests/hosting/netlify-rehearse.mjs
bash tests/hosting/clean-proof.sh   # container candidate: Vite → Next → Vite behind a TLS front door
```

Stop any `next dev`/`next start` on 3413, 3471, 3472, 3478, 3495, 3496 or 3497 first; the suites
start their own servers on loopback. Run the Netlify rehearsal from a regular clone (not a
`git worktree`: netlify-cli resolves `base = "client-v2"` from the repository root).

### What the offline Netlify rehearsal proves

`tests/hosting/netlify-rehearse.mjs` runs without a login, a project or a deploy:

1. `netlify build --offline` with the build-time settings only. The release gate and the adapter
   must build with no `SERVER_API_URL` or `SITE_ORIGIN` in the environment.
2. `netlify serve --offline` with the runtime settings added. The CLI runs its own build in the
   same process before serving, so that build sees the runtime values too. Build/runtime
   separation is therefore checked on the artifact: no file of `.next`, `.netlify/static`,
   `.netlify/functions-internal` or `.netlify/edge-functions` contains a runtime value, while the
   server function renders from `SERVER_API_URL`, writes `SITE_ORIGIN` into the canonical link,
   and the proxy edge function answers 429/503 from its own `SERVER_API_URL` read. The browser
   API compiled into the build points at a different, closed port, and the scan must find that
   build-time value (a control showing it would see an inlined runtime value).
3. Exact client statuses 404, 429 (with `Retry-After`) and 503; robots header equal to the meta;
   the `/aboutus` redirect; immutable hashed assets; no SPA fallback.

It does **not** prove: the client-visible 403 (netlify-cli 27.31.0 turns every function 403 into
its own 404 after probing static fallbacks, `dist/utils/proxy.js`, so only the function's 403 is
asserted), hydration on a Netlify domain, hosted media, timings on Netlify's infrastructure, or a
deployed restore. Those are owner-gated proofs on the draft (§6).

## 2. Configuration

Nothing secret belongs here: Firebase web keys are public identifiers, and no admin key, token or
cookie is ever configured. Origins are bare (no `/api`, no trailing slash). Each environment has
its own build; never reuse a draft artifact for production.

| Variable                                                                 | When    | Used by                                               | Draft (new project, staging services)                                                                 | Production (owner-gated, §7)                                                                                         |
| ------------------------------------------------------------------------ | ------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_API_URL`                                                    | build   | browser API and SignalR hubs                          | public HTTPS origin of the isolated staging API                                                       | production API origin                                                                                                |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_APP_ID` | build   | browser sign-in                                       | staging Firebase web app (`expertbridge-stg-413`, auth domain `expertbridge-stg-413.firebaseapp.com`) | production Firebase web app (`expert-bridge.firebaseapp.com`)                                                        |
| `NEXT_PUBLIC_MEDIA_ORIGIN`                                               | build   | presigned upload and readback                         | staging storage origin in the staging API's presigned URLs (HTTPS)                                    | production storage origin (HTTPS)                                                                                    |
| `NEXT_PUBLIC_MEDIA_CACHE_CONTROL`                                        | build   | signed `Cache-Control` and `x-amz-meta-cache-control` | exactly the staging API's `AwsS3__CacheControl`                                                       | exactly the production API's `AwsS3__CacheControl` (currently `public,max-age=31536000`)                             |
| `NEXT_PUBLIC_MEDIA_MAX_SIZE`                                             | build   | signed `x-amz-meta-max-size`                          | exactly the staging API's `AwsS3__MaxFileSize`                                                        | exactly the production API's `AwsS3__MaxFileSize` (currently `157286400`)                                            |
| `EB_RELEASE_BUILD=1`                                                     | build   | `next.config.ts` release gate                         | set by `netlify.toml`                                                                                 | set by `netlify.toml` and the `Dockerfile`                                                                           |
| `EB_FIXTURE_BUILD=1`                                                     | build   | relaxes only the origin rule of the gate              | **never**                                                                                             | **never**; set only by the offline rehearsals (`tests/hosting/netlify-rehearse.mjs`, `tests/hosting/clean-proof.sh`) |
| `SERVER_API_URL`                                                         | runtime | server rendering of public documents and the proxy    | staging API origin reachable from Netlify functions                                                   | production API origin reachable from the server function                                                             |
| `SITE_ORIGIN`                                                            | runtime | canonical links and metadata                          | `https://<draft domain>`                                                                              | the approved production origin                                                                                       |

- On Netlify, set all of them in the project's environment variables. Build-time values are
  inlined into JavaScript; runtime values are read by the server function and the edge proxy on
  each request (§1 shows they are not compiled in). Nothing needs `SERVER_API_URL` at build time:
  `/` and `/home` render per request. Scoping variables to builds or functions is a paid Netlify
  feature and is not required.
- `EB_RELEASE_BUILD=1` fails the build, listing every missing or malformed value, instead of
  shipping a client whose uploads cannot work. `NEXT_PUBLIC_API_URL` and
  `NEXT_PUBLIC_MEDIA_ORIGIN` must be HTTPS origins on public host names: loopback, private and
  link-local addresses and reserved names (`localhost`, `.local`, `.test`, `.example`, `.invalid`,
  `example.com`) fail the gate. Only an explicit fixture build (`EB_FIXTURE_BUILD=1`, which prints
  a warning) accepts them, and such an artifact is never deployed. The two media values are signed
  into every upload URL by `S3Service` (`server/ExpertBridge.Application/Services/S3Service.cs`); a
  different value is an S3 `403 SignatureDoesNotMatch`. Change them together with the API
  settings. The local upload limit is separate: the smaller of the presign validator's 100 MiB and
  the signed maximum.
- Builds without the media settings (local development, test builds) show "Attachments are
  unavailable: media storage is not configured for this build" instead of hiding the picker.
- Before any deploy confirm, for that environment's origin: the API CORS list contains it, the
  Firebase authorized domains contain it, and the storage CORS allows `PUT` (with the signed
  headers) and `GET` from it.

### Search indexing

Every route is `noindex` until the owner approves public indexing. `src/contracts/robots.ts` is the
single policy: the `X-Robots-Tag` header (`next.config.ts`) and each page's robots meta say the
same thing (`noindex, nofollow`, or `noindex, follow` for sign-in, sign-up, verification and
search). Enabling indexing for public documents is a separate, owner-approved change to that file,
the layout metadata and the browser assertions in `tests/architecture.mjs`; staging, the draft and
private routes stay `noindex`.

### Public document statuses

| Outcome of the anonymous read and its visibility check | Status                                                     | Decided in     | Body                                         |
| ------------------------------------------------------ | ---------------------------------------------------------- | -------------- | -------------------------------------------- |
| Visible                                                | 200                                                        | render         | the document                                 |
| Missing, hidden or malformed ID                        | 404                                                        | render         | not-found page                               |
| Denied (401/403)                                       | 403                                                        | render         | `src/app/forbidden.tsx`                      |
| Throttled (429)                                        | 429, with the API's `Retry-After` when it sent a valid one | `src/proxy.ts` | self-contained status page with a retry link |
| Unreachable, timed out or 5xx                          | 503 (`Retry-After` passed on from an API 503)              | `src/proxy.ts` | same                                         |
| Unreadable answer                                      | 502                                                        | `src/proxy.ts` | same                                         |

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
- Browser fixtures behave like the API across a flow: a reply the fixture accepted is in every
  later thread read (`tests/feed-continuity-browser.mjs`), so assertions check the settled state
  after the follow-up read, Back, Forward and a refresh, not a transient optimistic one.
- Media: `tests/media-browser.mjs` drives the real picker against a storage fake that enforces the
  signed values; `tests/loopback` presigns with the API's own `S3Service` and AWSSDK.S3 4.0.24.1
  and verifies the SigV4 signature of every PUT.
- Connected checks and the draft use the isolated staging stack only (own Firebase project
  `expertbridge-stg-413`, database, storage and API). Never point a fixture, the draft or a test
  account at production.

## 4. CI troubleshooting

Workflow: `.github/workflows/span-gallery.yml` (runs on pull requests to `main`/`testing`): Span
gallery, container front door, Netlify artifact (offline build and serve of `netlify.toml` with
netlify-cli 27.31.0 from its lockfile and Deno 2.9.9), and Next routes with SignalR, media and
loopback.

| Symptom                                                                 | Cause and fix                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EADDRINUSE 127.0.0.1:3471/3472/3413/3478/3495/3496`                    | A previous server is still running; stop it.                                                                                                                                                                                                                                                                                                                                 |
| `Release build configuration is incomplete`                             | A release build (`EB_RELEASE_BUILD=1`) is missing a §2 value; set it, do not unset the gate.                                                                                                                                                                                                                                                                                 |
| A flow waits for a disabled control                                     | Session restore is slower on runners; wait for the enabled role (`disabled: false`), not for visibility.                                                                                                                                                                                                                                                                     |
| A flow waits for a count that appeared once and went away               | The fixture answered a follow-up read without the write it had accepted. Keep fixtures stateful and assert the settled state, never a transient one.                                                                                                                                                                                                                         |
| Prefetch requests never finish                                          | Routes not built return streamed 404s; browser suites use `waitUntil: "load"`, never `networkidle`.                                                                                                                                                                                                                                                                          |
| Prettier rewrites `src/design-system/tokens.css`                        | Generated file; do not format it (`git checkout` it after `prettier --write`).                                                                                                                                                                                                                                                                                               |
| Visual test font count changes                                          | Fonts come from `src/design-system/fonts.ts` (next/font); Arabic must stay in the body stack.                                                                                                                                                                                                                                                                                |
| Hosting proof request-count mismatch                                    | Every landing page and community side column reads both feeds and checks each showcased job; nothing is cached between requests (#413 K5).                                                                                                                                                                                                                                   |
| `must be a public HTTPS host, not loopback, private or reserved`        | A release build points at a local or reserved origin. Use the deployed origin; only the offline rehearsals set `EB_FIXTURE_BUILD=1`.                                                                                                                                                                                                                                         |
| `netlify build`: `Base directory does not exist: …/client-v2/client-v2` | Run from a regular clone; a `git worktree` makes netlify-cli treat `client-v2` as the repository root.                                                                                                                                                                                                                                                                       |
| `npm error 404 … is not in this registry` while installing netlify-cli  | A floating install resolved a dependency version published seconds earlier whose tarball was not yet served (run 50854877471: `@typescript-eslint/visitor-keys` 8.77.0). The CLI is installed with `npm ci` from `tests/hosting/netlify-cli/package-lock.json`; update that lockfile deliberately (`npm install --package-lock-only` there), never install the CLI unpinned. |
| `… is not netlify-cli 27.31.0` from the rehearsal                       | `NETLIFY_CLI` points at another version; use the lockfile install.                                                                                                                                                                                                                                                                                                           |

## 5. Draft deployment (new Netlify project, staging services)

Purpose: run the reviewed artifact on Netlify's infrastructure, on its own domain, against
staging services only, and collect the owner-gated proofs (§6) without any effect on production.
The owner runs it with their own Netlify access; agents and CI do not deploy.

**Never touched by the draft:** the `expert-bridge` site (its deploys, lock, base directory,
environment variables, domains and build hooks), the production API, production Firebase project
`expert-bridge` and production storage.

### 5.1 Prerequisites (owner)

1. **Draft domain.** A host name the owner controls, for example `v2-draft.<owner domain>`, not a
   `*.netlify.app` name (the staging comparison saw Netlify inject a comment into `<head>` there,
   React error #418; whether a custom domain avoids it is one of the proofs).
2. **Staging API on public HTTPS.** The staging stack is tunnel-only. Expose its API for the draft
   only through an exact-host HTTPS gateway (as in the P1 staging comparison): credentialed routes
   and CORS only for `https://<draft domain>`, WebSocket upgrade for both hubs, no cookies
   forwarded, a request budget, and a scheduled teardown date.
3. **Staging storage on public HTTPS** with CORS allowing `PUT` (signed headers) and `GET` from
   `https://<draft domain>`; record the staging API's `AwsS3__CacheControl` and
   `AwsS3__MaxFileSize`.
4. **Staging Firebase** (`expertbridge-stg-413`): add the draft domain under Authentication →
   Settings → Authorized domains. Use synthetic staging accounts only.

### 5.2 Create and configure the project

From a regular clone at the reviewed, tagged commit, in `client-v2/`, with netlify-cli from the
lockfile (§1) and `netlify login` as the owner:

```sh
netlify sites:create --name <draft-project> --account-slug <team>   # links this folder; no Git CI
netlify env:set NEXT_PUBLIC_API_URL https://<staging api gateway>
netlify env:set NEXT_PUBLIC_FIREBASE_API_KEY <staging web key>
netlify env:set NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN expertbridge-stg-413.firebaseapp.com
netlify env:set NEXT_PUBLIC_FIREBASE_PROJECT_ID expertbridge-stg-413
netlify env:set NEXT_PUBLIC_FIREBASE_APP_ID <staging app id>
netlify env:set NEXT_PUBLIC_MEDIA_ORIGIN https://<staging storage origin>
netlify env:set NEXT_PUBLIC_MEDIA_CACHE_CONTROL "<staging AwsS3__CacheControl>"
netlify env:set NEXT_PUBLIC_MEDIA_MAX_SIZE <staging AwsS3__MaxFileSize>
netlify env:set SERVER_API_URL https://<staging api gateway>
netlify env:set SITE_ORIGIN https://<draft domain>
```

- Do not connect the project to the Git repository (no continuous deployment), so pushes to
  `main` never build it. Record the project ID.
- Add `<draft domain>` as the project's custom domain (Domain management → Add a domain), create
  the DNS record the dashboard names, and wait for its certificate.
- Do not set `EB_FIXTURE_BUILD`. `netlify.toml` already sets `EB_RELEASE_BUILD=1`.

### 5.3 Build, deploy and publish on the draft project

```sh
netlify build --context production          # release gate + adapter, with the project's settings
netlify deploy --no-build --site <draft project id> --dir .netlify/static \
  --functions .netlify/functions-internal --message "v2 <tag> draft"     # unpublished; record the deploy ID
netlify deploy --no-build --site <draft project id> --dir .netlify/static \
  --functions .netlify/functions-internal --prod --message "v2 <tag> draft"
```

`--build` and `--dir .next` upload no server function (verified on CLI 27.31.0). Publishing with
`--prod` affects only the draft project: it is what its custom domain serves. Record both deploy
IDs and confirm the build ID in the served HTML.

### 5.4 Restore rehearsal on the draft project

Before §5.3, publish a legacy Vite build to the same project, so the draft has the same
Vite → v2 → Vite history as production would:

```sh
cd ../client && npm ci && npm run build      # with the staging VITE_ settings in the environment
netlify deploy --no-build --site <draft project id> --dir dist --prod --message "vite <commit>"
```

`client/netlify.toml` supplies its SPA fallback. Then publish v2 (§5.3) and time
`netlify api restoreSiteDeploy --data '{"site_id":"<id>","deploy_id":"<vite deploy id>"}'`
through verification (a deep link, sign-in and an API call) in a fresh and an already-open
browser. Publish v2 again the same way. This rehearses the production rollback without touching
`expert-bridge`.

### 5.5 Teardown

When the proofs are recorded on #413, or at the gateway's scheduled teardown date, whichever
comes first:

1. `netlify sites:delete <draft project id> --force` (deletes its deploys, functions and
   environment variables).
2. Remove the draft domain's DNS record.
3. Remove the draft domain from the staging Firebase authorized domains.
4. Close the staging API gateway and remove the draft origin from the staging API and storage
   CORS lists.
5. Delete the synthetic accounts and uploaded objects created during verification from staging.
6. Revoke any Netlify personal access token created for the draft; `netlify logout`.
7. Record on #413 what was removed and when.

## 6. Owner-gated proofs

These need the draft (§5) and the owner's access; the offline rehearsal and CI cannot provide
them. Record each result, with the draft deploy ID, on #413.

1. **Client-visible 403.** A denied job document answers 403 to the browser, with no job data in
   the HTML or Flight payload (the offline CLI shows only the function's 403).
2. **Hydration.** No React error #418 or hydration warning on SSR pages, on the custom domain and
   on the deploy's `*.netlify.app` URL (record whether the injected comment appears on either).
3. **Hosted media.** Signed image and video upload, readback, image decode and video playback
   against staging storage, for a post, a job and both discussions; then remove the objects.
4. **Timings.** Paired cold and warm measurements of `/`, `/home`, `/jobs` and job search: time to
   first useful cards, request count, bytes and any throttling (#413 K5 visibility reads), with
   the method of `design/P3-performance.mjs`. Cold means a new function instance.
5. **Deployed restore.** §5.4, timed through verification.
6. Also on the draft: exact statuses 200, 404, 429 with `Retry-After` and 503 as the client sees
   them, `X-Robots-Tag` equal to the robots meta, runtime settings reaching the server function
   (canonical links use `SITE_ORIGIN`), `/aboutus` → `/AboutUs`, sign-in, a member view and hub
   connection.

## Owner-required steps

Nothing in this list can be done or proven by an agent or by CI. Each needs the repository owner
(@moheladwy), and nothing is deployed until the owner starts it.

1. **Draft deploy** on a new Netlify project with its own domain, against staging services (§5),
   including its teardown.
2. **Deployed-artifact proof** on that draft (§6): the client-visible **403**, hydration, hosted
   media, timings and the deployed restore, plus the statuses and settings in §6 item 6.
3. **Host and domain approval** for production: the host (the existing Netlify site
   `expert-bridge`, or the container in `design/P1-hosting.md`), the production domain and the
   cutover window. Not approved yet.
4. **Production settings** for the approved host (§2 production column; the media values must
   equal the API's `AwsS3__CacheControl` and `AwsS3__MaxFileSize`), and the API CORS list,
   Firebase authorized domains and storage CORS for the production origin.
5. **Production cutover and observation** (§7) only after items 1–4 are signed off.

## 7. Production cutover (owner-gated; host not approved)

Do not start this section until the owner has approved the host, the domain and the window
(owner-required steps 3–5) and the draft proofs (§6) are recorded. The steps below apply if the
owner approves the existing Netlify site `expert-bridge`; for the container candidate follow
`design/P1-hosting.md` and `tests/hosting/clean-proof.sh` instead.

1. **Freeze**: lock auto-publishing on `expert-bridge` (Netlify → Deploys → _Lock to stop
   auto publishing_) so a push to `main` cannot replace either artifact during the window.
2. **Pin the rollback**: record the current published Vite deploy ID and its age; confirm it is
   inside retention for the full 21-day window plus margin. Archive its files with checksums
   (`netlify api getDeploy` + download, or rebuild from the recorded commit) as an ID-independent
   fallback.
3. **Configure**: set the §2 production values on the site; switch the site's base directory from
   `client` to `client-v2` so `client-v2/netlify.toml` applies (record the old value for the
   restore).
4. **Build** v2 from the reviewed, tagged commit in a clean clone:
   `cd client-v2 && npm ci --engine-strict && netlify build` (the release gate runs inside).
5. **Draft deploy** without publishing, from that build:
   `netlify deploy --site <id> --no-build --dir .netlify/static --functions .netlify/functions-internal`
   (no `--prod`). Record the deploy ID.
6. **Verify the deploy URL** read-only: guest landing, feed, post, job, profile and search
   documents (status, canonical, `X-Robots-Tag` equal to the robots meta, no private fields), a
   real 404, a denied document's 403, `/aboutus` → `/AboutUs`, sign-in, a read-only member view,
   hub connection, hydration without React error #418, and a media readback. No writes against
   production during verification.
7. **Publish** with `restoreSiteDeploy(site, nextDeployId)`; confirm the published ID and the build
   ID in the served HTML, then repeat the read-only smoke on the production origin.
8. **Observe** for 21 days: availability, 5xx, auth failures, hub reconnects, denied/missing
   outcomes and Web Vitals. Keep auto-publishing locked.

## 8. Restore (production)

Trigger: any isolation fault (another user's data, token or draft), sign-in or payment-path failure,
or a regression above the agreed thresholds.

1. Keep auto-publishing locked. `restoreSiteDeploy(site, viteDeployId)`.
2. If that deploy is gone, publish the archived Vite files with the recorded headers/redirects
   (`client/netlify.toml`) to the same site.
3. Switch the base directory back to `client` so later builds produce the Vite client again.
4. Confirm the restored build in a fresh and an already-open browser: deep links, sign-in, API calls.
5. Record elapsed time and the cause; resume only after a fix and a new approval.

Rehearsed: the Netlify artifact from this `netlify.toml`, offline (`tests/hosting/netlify-rehearse.mjs`,
§1: build without runtime settings, no runtime value in the artifact, runtime settings reaching the
function and the edge proxy, exact 404/429/503 statuses and the function's 403, robots, proxy
redirect, immutable assets; evidence in `design/P3-release.md`); the release gate failing a build
without a media value; the staging Netlify deploy switch (P1); and the container front-door switch
in `tests/hosting/clean-proof.sh`. Not rehearsed: anything in §5–§8 on Netlify's infrastructure
(the draft is the next step) and any deploy or restore on the production site.

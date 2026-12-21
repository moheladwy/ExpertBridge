# Client v2 release runbook (#413)

This covers a clean checkout, configuration, fixtures, CI troubleshooting, the production deploy and
the restore. It assumes the Netlify site `expert-bridge` keeps the production origin and that the
legacy Vite deploy stays restorable for the whole rollback window (21 days). `client/` and the
backend are never changed to reverse a frontend release.

## 1. Clean checkout

Requirements: Linux (checkout symlinks), Node 22.24.0 and npm 10.9.4 (`.nvmrc`, `engines`), Docker
for the hosting proof, .NET 10 SDK for the loopback hub/media check, `ffmpeg` for the media fixture.

```sh
git clone https://github.com/moheladwy/ExpertBridge.git && cd ExpertBridge/client-v2
npm ci --engine-strict
npx playwright install --with-deps chromium --only-shell
npm run typecheck          # next typegen (app + gallery) and tsc
npm run lint               # eslint, zero warnings
npm test                   # unit/component/contract tests (node:test + tsx)
npm run test:contracts     # Span handoff ↔ Figma variant contract
npm run test:boundaries    # server-only / client import isolation
npm run test:e2e           # production build + fixture API + every route flow (22 groups)
npm run gallery:build && npm run test:visual
npm run test:loopback      # real SignalR hubs and presigned media against a local .NET fixture
bash tests/hosting/clean-proof.sh   # TLS front door: Vite → Next → Vite with byte verification
```

Stop any `next dev`/`next start` on 3413, 3471 or 3472 first; the browser suites start their own
servers on loopback.

## 2. Configuration

All values are bare origins (no `/api`, no trailing slash). Nothing secret belongs here: Firebase web
keys are public identifiers, and no admin key, token or cookie is ever configured.

| Variable | Used by | Production value |
| --- | --- | --- |
| `SERVER_API_URL` | server components (public documents) | API origin reachable from the Next runtime |
| `SITE_ORIGIN` | canonical links and metadata | `https://expert-bridge.netlify.app` (or the approved domain) |
| `NEXT_PUBLIC_API_URL` | browser API and SignalR hubs | public API origin (must be in API CORS) |
| `NEXT_PUBLIC_MEDIA_ORIGIN` | presigned upload/readback | storage origin returned in presigned URLs |
| `NEXT_PUBLIC_FIREBASE_API_KEY`, `_AUTH_DOMAIN`, `_PROJECT_ID`, `_APP_ID` | browser sign-in | production Firebase web app (`expert-bridge.firebaseapp.com`) |

`NEXT_PUBLIC_*` values are inlined at build time: build once per environment, never reuse a staging
artifact in production. Before cutover confirm: the API CORS list contains the site origin, the
Firebase authorized domains contain it, and the storage CORS allows `PUT`/`GET` from it.

## 3. Fixtures

- Unit and browser suites need no network: `tests/architecture.mjs` starts a fixture API on 3472
  that both Next (server) and the browser reach, and Playwright routes Firebase Identity Toolkit and
  SignalR. Fixture identifiers live at the top of `tests/architecture.mjs`.
- Connected checks use the isolated staging stack only (own Firebase project `expertbridge-stg-413`,
  database, storage and API). Never point a fixture or test account at production.

## 4. CI troubleshooting

Workflow: `.github/workflows/span-gallery.yml` (runs on pull requests to `main`/`testing`).

| Symptom | Cause and fix |
| --- | --- |
| `EADDRINUSE 127.0.0.1:3471/3472/3413` | A previous server is still running; stop it. |
| A flow waits for a disabled control | Session restore is slower on runners; wait for the enabled role (`disabled: false`), not for visibility. |
| Prefetch requests never finish | Routes not built return streamed 404s; browser suites use `waitUntil: "load"`, never `networkidle`. |
| Prettier rewrites `src/design-system/tokens.css` | Generated file; do not format it (`git checkout` it after `prettier --write`). |
| Visual test font count changes | Fonts come from `src/design-system/fonts.ts` (next/font); Arabic must stay in the body stack. |
| Hosting proof request-count mismatch | The community side column makes one cached anonymous showcase read per five minutes per process. |

## 5. Production deploy (owner-approved window only)

1. **Freeze**: lock auto-publishing on `expert-bridge` (Netlify → Deploys → *Lock to stop
   auto publishing*) so a push to `main` cannot replace either artifact during the window.
2. **Pin the rollback**: record the current published Vite deploy ID and its age; confirm it is
   inside retention for the full 21-day window plus margin. Archive its files with checksums
   (`netlify api getDeploy` + download, or rebuild from the recorded commit) as an ID-independent
   fallback.
3. **Build** v2 from the reviewed, tagged commit with production variables (section 2), using
   `client-v2/netlify.toml` (`@netlify/plugin-nextjs`, publish `.next`).
4. **Draft deploy** to `expert-bridge` without publishing (`netlify deploy --site <id> --dir .next`
   from the build, no `--prod`). Record the deploy ID.
5. **Verify the draft URL**: guest landing, feed, post, job, profile and search documents (status,
   canonical, no private fields), a real 404, sign-in, a read-only member view, hub connection and a
   media readback. No writes against production during verification.
6. **Publish** with `restoreSiteDeploy(site, nextDeployId)`; confirm the published ID and the build
   ID in the served HTML, then repeat the read-only smoke on the production origin.
7. **Observe** for 21 days: availability, 5xx, auth failures, hub reconnects, denied/missing
   outcomes and Web Vitals. Keep auto-publishing locked.

## 6. Restore

Trigger: any isolation fault (another user's data, token or draft), sign-in or payment-path failure,
or a regression above the agreed thresholds.

1. Keep auto-publishing locked. `restoreSiteDeploy(site, viteDeployId)`.
2. If that deploy is gone, publish the archived Vite files with the recorded headers/redirects
   (`client/netlify.toml`) to the same site.
3. Confirm the restored build in a fresh and an already-open browser: deep links, sign-in, API calls.
4. Record elapsed time and the cause; resume only after a fix and a new approval.

Rehearsed on isolated staging: Netlify deploy switch (P1) and the TLS front-door switch in
`tests/hosting/clean-proof.sh` (Vite → Next → Vite with byte verification, about 3 s).

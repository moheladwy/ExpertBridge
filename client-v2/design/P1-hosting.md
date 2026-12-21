# Hosting decision record · W1 · host pending owner confirmation

**Status (2026-12-21, #413 J29):** the production host is **not approved**. Owner decision: the
next step is a draft on a **new Netlify project with its own domain**, built from
`client-v2/netlify.toml` with `@netlify/plugin-nextjs` 5.16.13 and pointed at the isolated
staging API, staging Firebase and staging storage; the existing `expert-bridge` site is left
untouched (`docs/RELEASE.md` §5). That draft re-checks the Netlify findings in the staging
comparison below (the `*.netlify.app` hydration injection, now also on a custom domain, and
cold-function latency) and collects the owner-gated proofs (`docs/RELEASE.md` §6). The candidates
for production remain the existing Netlify site `expert-bridge` (keeping the production origin)
and the container (`Dockerfile`, `tests/hosting/clean-proof.sh`); the cutover is a separate,
owner-gated step (`docs/RELEASE.md` §7–§8). Update this record with the decision.

**Earlier decision (owner, 2026-12-20; replaced only if the owner confirms the proposal above):** host the Next.js client as the Node standalone container behind Caddy on the VPS, on a new production domain. Netlify keeps serving the Vite client until the approved cutover and remains its rollback target during the observation window. The domain, Firebase authorized domain, API CORS origin and redirect from `expert-bridge.netlify.app` are P3/P4 prerequisites. Owners: deployment and rollback, moheladwy. Adapter policy: pin Next and Node exactly; rebuild the image by digest from a reviewed commit.

Both candidates have staging evidence against the isolated `expertbridge-stg-413` authority (below). Production, its Netlify site and its Firebase project were not changed. Do not deploy the rehearsal images or the demo archive.

## Reproduce the offline switch

Run as an ordinary Linux user with a local Docker Engine and BuildKit, Git, Bash, GNU tar, OpenSSL, Node from `.nvmrc`, npm and Chromium's system libraries. From `client-v2/`:

```sh
npm ci --engine-strict
npx playwright install --only-shell chromium
TMPDIR="${TMPDIR:-$HOME/.cache}" bash tests/hosting/clean-proof.sh
```

The temporary directory must already exist and be accessible to Docker. Use a clean checkout. Each run passes its build's immutable image ID into the probe instead of resolving a potentially stale tag. Builds need access to npm and the image registry. The script archives `HEAD:client` outside the checkout, builds with demo settings, archives the output and Netlify routing settings, extracts and compares the bytes. It builds the standalone candidate from `client-v2` alone; the `.dockerignore` allowlist excludes local env files, legacy source, gallery and test fixtures. The runtime has no access to the build stage. Public SDK configuration is compiled in; `SERVER_API_URL` and `SITE_ORIGIN` are runtime origins. Never pass admin credentials to a build.

The runtime check shares a private network namespace between Node and Nginx. Neither container publishes ports. Both have read-only root filesystems, CPU/memory limits and no extra capabilities. A temporary certificate is trusted only by the probe. It serves the extracted Vite snapshot, switches to Next, tests guest HTML and assets, and restores the snapshot without restarting the front door. Restore timing starts before rewriting the proxy configuration and ends after verification. It excludes archive retrieval and extraction. Test containers and the temporary certificate are removed; the local `eb413-local:proof` tag remains for reruns.

## Local evidence

The rehearsal used Vite source tree `ef960888e6fc13dd4278d7ab112f0592099ae4fc` and a demo build with 204 files (manifest SHA-256 `0da079a7c652c25c79e97b9edf9b7c7f8cc53a091fd33accfd283fd540201747`). A local run of standalone image `sha256:c5ba9fd7a69b87994c524c0b3179a83fb15fffefd08fe1e67965755f55cc5b26` verified nine Next assets, a visible HTML 404 and the separate Flight response. Restoring Vite and checking every file took 3941.4 ms in that run. Timing is local evidence only, not a launch budget.

Each reload tests the pending Nginx file before activation. A failed candidate still triggers a restore and verification attempt. Failures during rollback, logging and cleanup must not replace the first error. `tests/hosting-switch.test.mjs` exercises those branches through fault injection.

## Findings and limits

- Raw Next 16.5.3 returned HTTP 404 for a removed post but without an HTML heading when JavaScript was disabled; the message was only in the Flight payload. The Nginx candidate substitutes the branded unmatched-route response for dynamic document 404s, with no-store. It preserves the original public URL, skips Flight and does not intercept API access failures as missing content. The host test checks the wire response, then replays the exact HTML in Chromium with scripting disabled. Plain `next start` is not a substitute for this front door. A Netlify candidate needs an equivalent passing check independently.
- The first guest request and median of five subsequent requests use a tiny local fixture and a new TLS connection each time, not production cold-start measurements, a capacity study or a comparison against Vite.
- The Vite snapshot is a clean source build, **not** downloaded live deploy bytes. SPA fallback and direct asset integrity are checked; existing authenticated tabs, retained lazy chunks across rollout and the ID-independent live-site republish still need rehearsal.

## Required before selecting a host

1. Approve an isolated API, database, storage and Firebase project with fixed test origins; seed participants and an outsider. Verify exact credentialed CORS, WebSocket upgrade and fallback origins, email actions and a real Google popup. Never reuse production users or storage.
2. Test the same fixture set on a separate Netlify site and the container candidate. Require documented configuration and artifact IDs, real session changes with old/new tabs, reconnect delivery on both hubs, presigned upload/playback and cleanup, visibility after moderation/removal, health, capacity, failure handling and a timed same-origin restore.
3. Record the deployment owner, cost, adapter/update policy, retained Vite deploy and verified independent archive with effective redirects and headers. Prefer preserving the production origin; a different origin requires an approved domain migration. Rehearse again within seven days of launch. No production switch without sign-off and an agreed observation window.
## Staging comparison · 2026-12-20

Same candidate (`2c150f75`), same staging API, database, storage and Firebase project, synthetic participants plus an outsider. The API was exposed for this test only through an exact-host HTTPS gateway: GET-only guest posts, credentialed routes only for the staging site origin, a 20 r/s budget, no cookies forwarded and a scheduled teardown.

| Check | Netlify (`eb413-architecture-stg`, adapter 5.16.13) | Node standalone behind Nginx (VPS) |
|---|---|---|
| Guest SSR, canonical, true 404s, Flight | Pass | Pass |
| Staging email sign-in, project history, live hub send/receive, outsider denial, hard reload, sign-out | Pass | Pass |
| Signed image and video PUT, readback, decode, cleanup | Pass (browser on the site origin) | Pass |
| Hydration | **Fails on every SSR page**: Netlify injects a promotional HTML comment into `<head>` on `*.netlify.app`, so React reports error #418 and re-renders the root on the client | Clean |
| Guest post, 60 requests at concurrency 6 | p50 613 ms, p95 3.7 s (cold function instances; SSR crosses to the VPS API) | p50 542 ms, p95 1.2 s (co-located with the API) |
| Prerendered page, same load | p50 31 ms, p95 466 ms (CDN) | n/a |
| Next → Vite restore, through byte verification | 10.4 s (deploy restore API 3.3 s; 202/202 files) | 0.52 s switch, 3.8 s full verification (204/204 files) |
| Vite login after restore | Pass | Pass |
| Origin change | None (current production host) | Requires a new production domain, Firebase authorized domain and CORS update |
| Cost | Free plan; environment-variable scopes are a paid feature | Existing VPS; adds operational load and a single host |

Netlify deployment notes, verified on CLI 27.31.0: `netlify deploy --build` uploaded `.next` without the server function (every route 404), and `--remote` attempted a Git push. A working deploy is `netlify build` followed by `netlify deploy --no-build --dir .netlify/static --functions .netlify/functions-internal`, with the `/_next/static/*` immutable header declared in `netlify.toml` because CLI deploys do not carry the adapter's in-memory configuration.

The Vite production build itself is unaffected by the injected comment because it does not hydrate server HTML. Whether a custom domain avoids the injection on Netlify is unverified.
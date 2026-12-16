# Issue #413: Migrate the web client from Vite and React Router to Next.js

Status: **draft for review**
Baseline: `main` at `a0235920` (2026-12-15)
Tracking issue: [#413](https://github.com/moheladwy/ExpertBridge/issues/413)
Design input: [#462](https://github.com/moheladwy/ExpertBridge/issues/462), the Span design system (closed and complete)

---

## 1. Goal and non-goals

### Goal

Move `client/` from Vite 8 and React Router 7 to the Next.js App Router, with five outcomes:

1. Eligible public pages serve crawlable HTML and link-preview metadata in the first response.
2. Every existing URL, query parameter, redirect, and workflow keeps working.
3. The authentication model and the RTK Query cache behaviour from #449–#465 are unchanged.
4. The client deploys and rolls back independently of the ASP.NET Core API.
5. The client adopts the Span tokens and components from #462.

### Non-goals

- **Server-side sessions or private server rendering.** Firebase Auth stays in the browser. The API stays the only authorization boundary (§6.2).
- **Changes to the Blazor admin app** (`server/ExpertBridge.Admin`).
- **New product features:**
  - Markdown (#359), Contact Us (#333) and the video player (#254) ship separately under their own issues.
  - The new stack must not block them. Where a migrated component touches one of them (for example `MediaCarousel`), this plan only keeps today's behaviour.
- **API changes** beyond what the new origin needs: CORS (§9.3) and possibly rate-limit keying (§12, R7).

---

## 2. Current state (verified on `a0235920`)

| Area | Fact | Evidence |
|---|---|---|
| Stack | React 19.2, React Router 7, Redux Toolkit 2 with RTK Query, Tailwind 4, Firebase 12, `@microsoft/signalr`, `react-player` and `@vidstack/react` | `client/package.json` |
| Size | 193 TS/TSX files, about 29.3k lines. 55 files import `react-router`. 109 `Link`, 71 `useNavigate`, 18 `useParams`, 8 `useSearchParams`, 6 `useLocation` and 6 `<Navigate>` uses. | grep over `client/src` |
| Routes | 28 entries: 23 children of `App`, plus `login`, `signup`, `verify-email`, `onboarding` and `*`. All are lazy, wrapped in `ErrorBoundary` + `Suspense` through `lazyWithRetry`. This matches the 28 client routes in the #462 route inventory. | `client/src/routes.tsx` |
| Store | A module-level singleton: `export const store = configureStore(...)`, plus `setupListeners(store.dispatch)` at import time | `client/src/app/store.ts:7-19` |
| Folder clash | `client/src/app/` holds the store, hooks and listener middleware. Next.js treats `src/app/` as the App Router root. | `client/src/app/{store,hooks,listenerMiddleware,withTypes}.ts` |
| Env | `import.meta.env.VITE_*` in `lib/util/config.ts` and `lib/firebase/index.ts`. Values are baked in at build time; the Dockerfile passes them as `ARG`s. | `client/src/lib/util/config.ts:2-8`, `client/Dockerfile` |
| Firebase | `initializeApp`, `getAuth` and `getMessaging` run when the module loads. `getMessaging` throws outside a browser. | `client/src/lib/firebase/index.ts:15-17` |
| Auth | Browser-only Firebase. `TokenManager` caches the ID token, and `AuthStateManager` owns the single `onAuthStateChanged` listener. `ProtectedRoute` guards on the client and redirects to `/login`. | `client/src/lib/services/*`, `client/src/routes/ProtectedRoute.tsx` |
| Data | RTK Query `apiSlice` with retry. The session token (`features/api/session.ts`) and the optimistic and removal registry (`features/api/optimisticEntity.ts`) are keyed per store `dispatch`. | `client/src/features/api/*` |
| Realtime | Two hubs, `/api/messagingHub` and `/api/notificationsHub`. They connect with `access_token` in the query string and start inside RTK cache lifecycles. | `features/messages/messagesSlice.ts:194`, `features/notifications/notificationsSlice.ts:82`, `server/ExpertBridge.Api/Extensions/Firebase.cs:119-121` |
| Uploads | Presigned S3 `PUT` straight from the browser | `client/src/features/media/mediaSlice.ts:21-48` |
| Browser state | `localStorage`: drafts (`post-draft`, `job-posting-draft`, `post-edit-draft-<id>`), `recentSearches`, theme key, and legacy `user`/`token` | grep `localStorage` |
| Tests | 212 Node `node:test` tests under `client/tests`. A custom loader resolves `@/` to `src/` and stubs config, token, auth, Firebase and SignalR. | `client/tests/register.mjs`, `npm run test:client` |
| CI | Node 22: `tsc --noEmit`, `eslint --quiet`, `test:client`, `build` | `.github/workflows/lint-typescript.yml:34-51` |
| Hosting | Netlify site `expert-bridge`. `base=client`, `publish=dist`, SPA rewrite `/* → /` (200). Netlify deploys `main` automatically, with deploy previews per PR. | `client/netlify.toml` |
| API | `https://expertbridge.aladawy.duckdns.org` through Caddy to the `ExpertBridgeApi` container on the VPS | `~/docker/caddy/config/Caddyfile` (host) |
| API CORS | One policy, `SignalRClients`, applies to every request through `app.UseCors(...)`. It allows credentials for five fixed origins: localhost 5173/3000/5174, `expert-bridge.netlify.app` and `khabier.netlify.app`. | `server/ExpertBridge.Extensions/CORS/Cors.cs:55-66`, `server/ExpertBridge.Api/Program.cs:123` |
| Guest API | Controllers are `[Authorize]` by default. Guest reads are `[AllowAnonymous]`: post by ID and similar posts, post feed, job posting by ID, similar and suggested jobs, job feed, post and job comments, profile by ID, paged posts and comments, skills, suggested, top reputation, and the whole search controller. | `PostsController.cs:89-243`, `JobPostingsController.cs:83-169`, `ProfilesController.cs:68-280`, `CommentsController.cs:121-163`, `SearchController.cs:18` |

### 2.1 Prior attempt

An earlier Next.js app, `client-v2/` (Next 16.1.1, App Router, a `makeStore` StoreProvider), arrived through #414, #415 and #417 in January 2026. It was deleted from `main` on 2026-03-20 in `5a1fbebb`, and the commit message gives no reason.

It was a **parallel rewrite** with its own components and slices. Since then, `client/` has taken 91 more commits, including the whole optimistic, cache and realtime work from #449–#465. Reviving `client-v2` would discard that work.

**This plan does not revive `client-v2`. It migrates `client/` in place** (§4). Open question Q1 (§13) asks why the first attempt stopped, so the same failure mode can be checked against this plan.

---

## 3. Version targets

- **Next.js:** the latest 16.x patch at kickoff. Today that is **16.5.2**, the 2026-12-15 security release.
  - Next.js 16 is the current LTS line.
  - Pin an exact version. Dependabot bumps patches.
  - Re-check the [support policy](https://nextjs.org/support-policy) at kickoff, and again before cutover.
- **Node.js:** 22 LTS in CI and in the Netlify build (`NODE_VERSION=22`). Next 16 requires `>=20.9`.
- **React:** keep 19.2.x, as pinned in `client/package.json`. Don't upgrade React in the same PRs.
- **Tailwind:** keep v4. Switch from `@tailwindcss/vite` to `@tailwindcss/postcss`.
- **Netlify runtime:** `@netlify/plugin-nextjs` v5, the OpenNext-based runtime. Netlify installs it automatically; pin it in `netlify.toml` for reproducibility.

---

## 4. Strategy: an in-place, incremental migration

This follows the official *Migrating from Vite* path:

1. **Stage A: Next hosts the existing SPA.**
   - A single optional catch-all route, `app/[[...slug]]/page.tsx`, renders today's `RouterProvider` app inside a client component loaded with `dynamic(..., { ssr: false })`.
   - Behaviour is identical. Only the build tool changes.
2. **Stage B: strangle routes into the App Router**, one route group per PR (§7).
   - A migrated route gets a real `app/<segment>/page.tsx`. Next resolves the specific segment before the catch-all, so it takes over.
   - The SPA keeps the routes that haven't moved yet.
3. **Stage C: remove React Router**, once the catch-all serves only the 404 page.

**Why not a parallel app:** one codebase means the RTK slices, the optimistic registry and the 212 tests keep working throughout. No code gets copied, and that rules out the drift that sank `client-v2`.

**Why not a big-bang rewrite:** every PR stays shippable. Stage A on its own already proves the deploy and rollback path.

### Keeping production on Vite until cutover

`client/package.json` keeps two build scripts until cutover:

- `build:vite`: `tsc -b && vite build`. Production uses this, unchanged.
- `build:next`: `next build`. Staging uses it (§9).

Both builds compile from the same `src/`. CI runs both (§10.1). The Netlify production context keeps `build:vite` and `publish=dist` until the cutover PR (§11).

---

## 5. Prerequisite refactors (PR 1, shipped on Vite with no behaviour change)

These are safe on the current stack and make the Next.js build possible. Each item gets a regression test or uses the existing suite.

1. **Rename `src/app/` to `src/store/`.**
   - Update every import: `@/app/hooks`, `@/app/store`, `./app/store.ts` and `listenerMiddleware`.
   - Update the test loader stub `'@/app/hooks'` in `client/tests/register.mjs`.
   - Done when `grep -r "@/app/" client/src client/tests` returns nothing.
2. **Replace the store singleton with a `makeStore()` factory.**
   - `src/store/store.ts` exports `makeStore()` and the types derived from it (`AppStore = ReturnType<typeof makeStore>`).
   - `setupListeners` moves out of module scope into the provider's effect, and the provider calls its unsubscribe on unmount.
   - `main.tsx` creates the store once with `makeStore()`.
   - Audit and remove any module that imports the store instance. Today only `main.tsx` does, but re-grep.
   - **Test:** two `makeStore()` calls share no cache, no session token and no optimistic registry. Dispatch into one and assert the other is unchanged.
3. **Add an environment shim: `src/lib/util/env.ts`.**
   - It reads `process.env.NEXT_PUBLIC_*` with static property access, which Next requires for inlining. The Vite build keeps working through `define`/`envPrefix`, or through a small fallback to `import.meta.env` that lives only in the Vite entry.
   - Map `VITE_SERVER_URL` → `NEXT_PUBLIC_SERVER_URL`, `VITE_API_KEY` → `NEXT_PUBLIC_FIREBASE_API_KEY`, and so on. Keep the full table in `client/.env.example`.
   - Fix the `VITE_MEAUSUREMENT_ID` typo in the Dockerfile. The code reads `VITE_MEASUREMENT_ID`.
   - **Test:** `config.ts` resolves the API base URL under both builds.
4. **Make Firebase browser-safe.**
   - `lib/firebase/index.ts` initializes lazily: `getFirebaseAuth()`.
   - `getMessaging` sits behind `await isSupported()` and only runs in the browser. It may not be needed at all: grep finds no consumer of `messaging`, so remove it if that holds.
   - Add `import "client-only"` to Firebase, `TokenManager`, `AuthStateManager` and the SignalR modules. A server import then fails the build instead of failing at runtime.
5. **Make storage access SSR-safe.**
   - Wrap `localStorage`, `window`, `document` and `navigator` access (14 files) in effect-time or guarded helpers.
   - Keep the storage keys unchanged, so drafts and theme survive the cutover.
6. **Remove dead legacy storage**, only if verified unused: `localStorage` `user`/`token`.

Exit for PR 1: `test:client` passes with 212 or more tests, `tsc`, lint and `build:vite` pass, and the production deploy preview behaves identically.

---

## 6. Target architecture

### 6.1 Layout (`client/`)

```
client/
  next.config.ts            # output target per §9, images.remotePatterns for S3 media
  src/
    app/                    # App Router (after the rename in §5.1)
      layout.tsx            # <html>, fonts (next/font), ThemeProvider, Providers
      providers.tsx         # "use client": StoreProvider, AuthPromptProvider, Toaster
      not-found.tsx         # real 404 status
      error.tsx, global-error.tsx
      (public)/             # server-rendered public pages
        page.tsx            # landing  /
        AboutUs/page.tsx    # case kept: /AboutUs
        privacy-policy/page.tsx
        posts/[postId]/page.tsx
        job/[jobPostingId]/page.tsx
        profile/[userId]/page.tsx
      (app)/                # client-heavy pages: NavBar shell, auth-aware
        home/page.tsx  feed/[postId]/page.tsx  jobs/...  search/...  ...
      (auth)/login  signup  verify-email  onboarding
      [[...slug]]/page.tsx  # Stage A/B only: the SPA host; removed in Stage C
    store/                  # renamed from src/app
    features/ lib/ views/ components/ hooks/ contexts/   # unchanged
```

### 6.2 Rendering and authorization model

| Route class | Render mode | Data |
|---|---|---|
| Static: `/`, `/AboutUs`, `/privacy-policy` | Static (prerendered at build) | None, or build-time data |
| Public detail: `/posts/:postId`, `/job/:jobPostingId`, `/profile/:userId` | Dynamic server rendering (`cache: "no-store"`) of a **guest-only** server fetch; client components hydrate for interaction | Server: anonymous `fetch` to the `[AllowAnonymous]` endpoints only. Client: RTK Query as today |
| Feed-context detail: `/feed/:postId`, `/jobs/:jobPostingId` | Same server shell and metadata as the canonical URL; the client reads the feed cache first, as `PostFromFeedPage` does today | `<link rel="canonical">` → `/posts/:postId` or `/job/:jobPostingId` |
| Personalized and authenticated: `/home`, `/jobs`, `/search/*`, `/notifications`, `/offers`, `/my-jobs/*`, `/profile`, `/onboarding`, create and edit pages, `/job/:id/applications` | Static shell plus client components (`"use client"`) | RTK Query in the browser with the Firebase token, unchanged |
| Auth: `/login`, `/signup`, `/verify-email` | Static shell plus client components | Firebase in the browser |

Rules:

- **R-A1.** Server code never receives, forwards or reads a user credential.
  - Server fetches send no `Authorization` header and no cookies.
  - They go through one module, `src/lib/server/publicApi.ts`, which has `import "server-only"`. It exposes only the listed guest endpoints.
  - Private server rendering is out of scope. If it is ever needed, it needs its own design, with a verified server session and tests, before any code.
- **R-A2.** Protected routes stay client-guarded, as `ProtectedRoute` does today. The API enforces authorization.
  - Next Proxy (middleware) is **not** used for authorization. Next.js itself does not classify Proxy bypasses as vulnerabilities, so Proxy is not a security boundary.
  - Proxy may be used for redirects only, if at all.
- **R-A3.** Server-rendered content is exactly what a signed-out visitor gets from the API today.
  - When the API returns 404 (including soft-deleted or moderated content), the page calls `notFound()`, which sends a real HTTP 404 and no content.
  - Detail pages are not cached in this migration: `no-store`. A deleted post can therefore never be served from a stale ISR page. ISR with on-demand revalidation is a later, separate optimization.
- **R-A4.** Viewer-specific fields in the server payload (`isUpvoted`, `isDownvoted`, ownership flags) are always the guest values.
  - The client must not show them as the signed-in user's state.
  - Either (a) don't seed the RTK cache from server data, and let the client query fetch with the token (double fetch, simplest), or (b) seed the cache only when the auth state resolves to signed-out.
  - Choose (a) for the prototype. Measure, then decide.

### 6.3 Store and session isolation

- `providers.tsx` creates the store once per browser tab: `useRef(makeStore())`. That is the documented RTK + Next pattern.
- No Server Component imports the store, slices or hooks. An ESLint `no-restricted-imports` rule enforces this for `src/app/**/page.tsx` and `layout.tsx` files without `"use client"`.
- Sign-out keeps its existing `resetApiState` path. `sessionToken` in `features/api/session.ts` already guards in-flight work across resets.
- **Test (new):** in one tab, sign in as user A, sign out, then sign in as user B. No cache entry, draft or optimistic registry state from A is visible.
  - Run this in Node with `makeStore`.
  - Run it in Playwright with two sequential sessions.
  - Also run it with two parallel browser contexts against a single `next start` server, to prove the server holds no shared state.

### 6.4 Navigation adapter

To keep the per-route diffs small (180+ call sites), add `src/lib/navigation.ts`:

- `useAppNavigate()`, `useAppParams()`, `useAppSearchParams()`, `useAppLocation()` and `<AppLink>`.
- In Stage A and B they delegate to React Router inside the SPA, and to `next/navigation` / `next/link` inside App Router pages. The choice is made by a context the two hosts provide.
- Migrate the call sites to the adapter in PR 1b: a mechanical change with no behaviour change on Vite. Route PRs then don't touch navigation calls.
- Stage C turns the adapter into thin re-exports of `next/navigation`, or inlines it.

**Behaviour parity to preserve:**

- `navigate(-1)` → `router.back()`.
- `replace` semantics.
- Navigation `state`: grep for its uses. Where state carries data, for example from feed to detail, switch to the RTK cache or to query params.
- `useSearchParams` in App Router client pages needs a `<Suspense>` boundary.

### 6.5 Realtime, media and browser-only modules

- **SignalR:** connections start only in browser cache lifecycles, as they do now. The `client-only` import guard enforces this. Preserve reconnect, reconnect after token refresh, and cleanup. The existing tests in `realtime-hubs.test.mjs` and `chat-live-merge.test.mjs` must stay green.
- **Media players** (`MediaCarousel`, `react-player`, `@vidstack/react`): load with `next/dynamic(..., { ssr: false })`. No visual redesign here; that is #254.
- **Uploads:** the presigned `PUT` is unchanged. The new origin must be in the S3 bucket CORS (§9.3).
- **Images:** `next/image` is optional and per component. Add the S3 media host to `images.remotePatterns`, which is how `client-v2` did it in `56a4c90c`. Don't convert all `<img>` tags in this issue.

### 6.6 Metadata and SEO

- Each public detail page implements `generateMetadata()` from the same deduplicated guest fetch. React `cache()` wraps `publicApi`, so the page and its metadata share one request.
  - Fields: `title`, `description` (text excerpt, HTML stripped, about 160 characters), `openGraph` (type, url, images from the first image media) and `twitter` (card).
- Add the canonical URL (§6.2) and `robots`: `noindex` on authenticated, auth, search and feed-context routes.
- Add `app/sitemap.ts` (static routes only at first) and `app/robots.ts`.
- **Verification:** `curl` the staging HTML, without JavaScript, for each public route. Assert `<title>`, `og:title`, `og:description`, canonical, and the main text appear in the initial response. Assert the 404 status for a missing ID.

### 6.7 Styling and Span (#462)

- **Step 1 (Stage A):** keep the current CSS (`index.css`, shadcn CSS variables, Roboto via `@fontsource`). Fonts may move to `next/font` later.
- **Step 2 (after the routes reach parity, PR "span-tokens"):**
  - Add Span `tokens.css` from the #462 handoff as `src/styles/span-tokens.css`. Map the shadcn CSS variables (`--background`, `--primary`, `--ring` and the rest) onto the Span semantic tokens, for light and dark. This rebrands every shadcn component globally in one reviewable diff.
  - Apply Span typography (IBM Plex) and the 3 px focus ring `#9FBFFF`.
  - Verify contrast is at least 4.5:1 with the #462 `Contrast.csv` pairs.
- **Step 3 (per component, after Step 2):**
  - Restyle against the Figma components: Button, Field, Dropdown, Navigation, Tabs, Card, List, Table, Media, Notification, Dialog, Toast.
  - The new responsive navigation replaces `NavBar` and its resizable navbar. That covers the #402 requirements: no `minWidth: 800px`, no 100%→40% width animation, an accessible mobile menu, a skip link and focus order.
  - Each component PR links its Figma node and passes the keyboard and focus checks in §10.3.

Separating the framework migration (Steps 1 and Stage B) from the visual rebrand (Steps 2–3) keeps each PR's regression surface to one kind of change.

---

## 7. Route migration order (Stage B)

Each row is one PR. It adds `app/...` pages, removes the matching entries from `routes.tsx`, and adds that route's rows to the parity matrix (§10.2).

| # | Routes | Render | Why this order |
|---|---|---|---|
| B1 | `/posts/:postId` (public detail prototype) and `/my-jobs/:jobId` (authenticated workflow prototype: job detail plus chat hub) | SSR guest shell / client | The issue's step-1 prototypes. They prove R-A1–A4, metadata, the SignalR lifecycle and protected navigation. |
| B2 | `/`, `/AboutUs`, `/privacy-policy` | Static | Simplest. Proves the static path and its Lighthouse numbers. |
| B3 | `/login`, `/signup`, `/verify-email`, `/onboarding` | Client | Auth flows before the feeds. Covers redirect targets and `returnTo`. |
| B4 | `/home`, `/feed/:postId`, `/posts/create`, `/posts/:postId/edit` | Client (feed-context shell) | Post workflows. Feed cache and optimistic tests. |
| B5 | `/jobs`, `/jobs/:jobPostingId`, `/job/:jobPostingId`, `/job/:jobPostingId/applications`, `/job-postings/create`, `/job-postings/:jobPostingId/edit` | SSR guest shell for `/job/:id`, client for the rest | Job workflows. Delete and append regression from #461. |
| B6 | `/profile`, `/profile/:userId` | Client / SSR guest shell | Profile pagination from #448. |
| B7 | `/search/p`, `/search/u`, `/search/jobs` | Client, `noindex` | Query parameter parity. |
| B8 | `/notifications`, `/offers`, `/my-jobs` | Client | Notification hub and offer state from #449–#457. |
| C | Remove `[[...slug]]`, `react-router-dom`, `routes.tsx`, `ProtectedRoute` (replaced by a `RequireAuth` client wrapper), `lazyWithRetry` (Next does chunking and retries), Vite config and `index.html` | | After cutover and the rollback window (§11) |

**URL parity rules:**

- Keep the case-sensitive `/AboutUs`, and add a `301` from `/aboutus` and `/about`. Q3 (§13) asks whether to make the lowercase form canonical.
- Keep both detail forms: `/posts/:id` with `/feed/:id`, and `/job/:id` with `/jobs/:id`.
- Keep the cache-miss fallback of the feed-context pages to the network fetch.
- Unknown paths return a real `404` status. The SPA returns 200 today.
- Trailing slash: Next's default, no trailing slash. Verify old links with a slash redirect correctly.

---

## 8. Data layer details

- RTK Query endpoints, tags, optimistic helpers and lifecycle code stay as they are.
- `useAppDispatch` and `useAppSelector` (renamed path) are used only in client components.
- `keepUnusedDataFor`, `refetchOnFocus` and `refetchOnReconnect` behaviour is unchanged. `setupListeners` now runs in the provider effect.
- `retry` in `apiSlice` is unchanged.
- **Hydration:** don't seed the cache in B1 (R-A4 (a)). Record server and client timings in the B1 PR. Seed later only for signed-out visitors.
- **Server fetch module:** `src/lib/server/publicApi.ts`.
  - It reads `process.env.SERVER_API_URL`, a server-only variable, and falls back to `NEXT_PUBLIC_SERVER_URL`.
  - Timeout of 5 seconds. One retry on network error, none on 4xx.
  - It maps 404 to `notFound()`. Other errors become the route's `error.tsx` with a retry button. It never renders partial content.

---

## 9. Deployment

### 9.1 Target decision (made in PR 2, recorded in `docs/client-deployment.md`)

| Option | Pros | Cons |
|---|---|---|
| **Netlify + OpenNext runtime (recommended first)** | Already the production host. Deploy previews per PR. Atomic deploys with instant rollback ("Publish deploy" on any earlier deploy). SSR runs in Netlify Functions, with no VPS load. No new domain. | Function cold starts on SSR pages. Plan limits on function invocations. Vendor runtime behaviour, so verify the 404 status, streaming and `notFound()`. |
| Docker `output: "standalone"` on the VPS behind Caddy | Full control. Same box as the API, so lowest latency to it. The VPS has 6 vCPU, 11 GiB RAM and 138 GiB free. | A new container and Caddy site, with health checks and log handling. Rollback means retagging the image. Adds load to the box running the API, worker, Postgres and Ollama. A VPS outage takes down the client too. |

**Proof required before choosing**, run on a staging deploy of Stage A plus B1:

1. An SSR detail page returns 200 with metadata. A missing ID returns a real 404.
2. Static pages are served from the CDN.
3. Cold-start TTFB p95 under 1.5 s and warm p95 under 400 ms, measured on 20 requests to a public detail page from an external host.
4. Uploads, both hubs and Google sign-in work from the staging origin.
5. A rollback rehearsal restores the previous Vite deploy in under 5 minutes, with the time recorded.

If Netlify fails 1–4, switch to Docker standalone. The plan doesn't otherwise depend on the choice.

### 9.2 Environments

- **Production:** `expert-bridge.netlify.app`. It stays on `build:vite` until cutover.
- **Staging:** a second Netlify site, `expert-bridge-next.netlify.app`, building `build:next` from `main`. Or use a branch deploy context on the same site. Decide in PR 2.
  - A fixed staging origin is required, because CORS (§9.3) needs an exact origin.
  - Per-PR preview URLs (`deploy-preview-N--…`) can't call the API with credentials unless they are listed. Previews of Next PRs stay UI-only, or run against a mocked API.
- **Netlify settings per context:** `NODE_VERSION=22`, `NEXT_PUBLIC_*` values, and `SERVER_API_URL`.

### 9.3 External configuration changes (one checklist, applied before B1 testing)

- [ ] **API CORS:** add the staging origin to `CorsPolicyNames.SignalRClients` (`Cors.cs:57-63`). Use an exact origin; no wildcard together with `AllowCredentials`. Better still, move the origins to configuration (`Cors:AllowedOrigins`) so a deploy doesn't need a code change. That's a small server PR with a unit test.
- [ ] **Firebase Auth authorized domains:** add the staging domain, for both Google popup and email-link flows.
- [ ] **S3 bucket CORS:** allow `PUT` and `GET` from the staging origin.
- [ ] **API rate limiting:** check whether server-side guest fetches from Netlify egress IPs share one limiter bucket (R7). If so, key the limiter for server traffic differently, or raise its limit. Verify before B1 load tests.
- [ ] **At cutover:** nothing changes if production keeps `expert-bridge.netlify.app`.

---

## 10. Testing and verification

### 10.1 CI (`.github/workflows/lint-typescript.yml`)

- **Keep:** `tsc --noEmit`, lint, `test:client` and `build:vite`.
- **Add:**
  - `build:next`.
  - A route-guard lint rule (§6.3).
  - `npm run e2e` (Playwright, Chromium) against `next start`, with the API mocked by MSW or Playwright route fixtures. Runs on PRs that touch `client/**`.
  - Later, an e2e job against staging with a test Firebase project and a seeded API (Q4).
- The Node test loader keeps resolving `@/` to `src/`. Update only the renamed `@/app/hooks` stub.

### 10.2 Route parity matrix (Playwright, generated from one table)

For each of the 28 routes, plus the alias and 404 rows: run direct navigation, a refresh, and in-app navigation into the route. Run them signed-out and signed-in, on desktop (1280) and mobile (375).

Assert:

- status code;
- final URL, including query parameters;
- the visible heading;
- protected routes redirect signed-out users to `/login` and come back afterwards;
- `/my-jobs/:jobId` chat connects;
- `/feed/:id` works from the feed and also on a cache miss;
- unknown paths and missing IDs return 404.

The matrix starts with the Stage A run, where every route is served by the SPA host. That gives a baseline that every later PR must keep green.

### 10.3 Behaviour and accessibility

| Area | Required checks |
|---|---|
| Auth | Email sign-up, verification, sign-in, Google popup, onboarding, token refresh past expiry (fake clock), sign-out resetting the cache |
| Isolation | The A → B session test from §6.3 |
| Posts and jobs | Create, edit, delete, vote (optimistic and rollback), comment |
| Jobs workflow | Apply, offer, accept and reject |
| Chat | Live message, reconnect |
| Notifications | Unread state and mark-read |
| Uploads | Upload image and video |
| Search | Query parameters survive a refresh |
| Accessibility | axe-core on every matrix route, with zero serious or critical issues. Keyboard: skip link, focus visible (3 px ring), menu traps and escape, focus restored after dialogs. |

### 10.4 Performance gate (Lighthouse CI)

Use six representative routes: `/`, `/home`, `/posts/:id`, `/job/:id`, `/profile/:id` and `/search/p?query=…`. Run them on the same seeded data, Moto G Power mobile emulation with slow 4G, five runs each, and take the median.

Thresholds were agreed before cutover against the **Vite baseline measured in PR 2**:

| Metric | Threshold |
|---|---|
| LCP | Not worse than baseline. Public detail pages must improve by at least 20%, since their HTML is now server-rendered. |
| CLS | ≤ 0.1, and not worse than baseline |
| INP or TBT (lab) | Not worse than baseline + 10% |
| Transferred JS (first load) | Not more than baseline. Report it per route. |

### 10.5 Staging sign-off record (`docs/issue-413-staging-signoff.md`)

The record contains:

- the matrix results;
- the `curl` metadata checks (§6.6);
- the isolation test;
- the Lighthouse table;
- the rollback rehearsal with timing;
- the external-configuration checklist (§9.3).

---

## 11. Cutover and rollback

1. **Preconditions:**
   - all of Stage B merged;
   - matrix, e2e, accessibility and performance gates green on staging;
   - sign-off record complete;
   - a rollback rehearsal done in the last 7 days.
2. **Cutover PR:** change the Netlify production context to `build:next`, plus the runtime plugin and publish settings. Keep `build:vite` and its config in the tree. Merge, then smoke-test production with the matrix in read-only mode, signed out plus one test account.
3. **Rollback** (any time in the window):
   - Use Netlify "Publish deploy" on the last Vite production deploy. That is instant and needs no code.
   - Or revert the cutover PR.
   - Write the exact steps in `docs/client-deployment.md` and rehearse them on staging.
4. **Rollback window:** 21 days with no rollback-worthy incident. After that, Stage C removes Vite, React Router, `routes.tsx`, the SPA host and `build:vite`, and updates the docs: `client/README.md`, root `CLAUDE.md` and `client/CLAUDE.md` (the `VITE_` env note), `.env.example`, `Dockerfile`/`nginx.conf` (replaced or deleted per §9.1), and CI.

---

## 12. Risks

| ID | Risk | Mitigation |
|---|---|---|
| R1 | Cross-user data leaks through server rendering | No credentials on the server (R-A1). The store is created per tab and never imported in Server Components (lint). Guest-only `no-store` fetches. Isolation e2e with parallel contexts. |
| R2 | Server HTML shows guest vote state to a signed-in user | Don't seed the RTK cache in B1 (R-A4). The client refetches with the token. |
| R3 | Regressions in the optimistic, cache and realtime work from #449–#465 | The code moves unchanged. The 212 Node tests run in CI on both builds. Matrix flows cover deletes, votes, chat and notifications. |
| R4 | `useSearchParams` and `useParams` behave differently (Suspense, typed params) | The adapter (§6.4), Suspense boundaries, and matrix checks for query-parameter preservation |
| R5 | Firebase popup or authorized-domain failures on the new origin | §9.3 checklist. Google sign-in is a staging gate. |
| R6 | Netlify runtime differences: 404 status, cold starts, function limits | The §9.1 proof, with the Docker standalone fallback |
| R7 | API rate limiter or abuse rules treat SSR egress as one client | Check before B1 load tests (§9.3). Server fetch timeouts with no retry storms. |
| R8 | Long migration overlaps feature work (#359, #333, #254) | The in-place strategy keeps new features in the same codebase. Feature PRs use the navigation adapter and don't add React Router-specific code. |
| R9 | The rebrand doubles the diff | The rebrand is separated (§6.7 Steps 2–3), after route parity |
| R10 | The same failure that ended `client-v2` | Q1. The in-place strategy avoids a second codebase. |
| R11 | Staging origin hard-coded in `Cors.cs` | Move CORS origins to configuration (§9.3) |

---

## 13. Open questions (for the owner)

- **Q1.** Why was `client-v2` removed in `5a1fbebb`? Scope, hosting, or time? The answer may change §4 or §9.
- **Q2.** Netlify plan limits for functions (invocations and runtime). Is a second Netlify site acceptable for staging?
- **Q3.** Should `/AboutUs` become `/about`, with a 301 from the old URL?
- **Q4.** Is there a test Firebase project and a seeded staging API, or should staging use production Firebase with test accounts? This decides whether CI e2e runs against staging or mocks only.
- **Q5.** What rollback window does the owner want? The plan assumes 21 days.
- **Q6.** Should the Span rebrand (§6.7 Steps 2–3) ship before or after cutover? The plan assumes after route parity and before Stage C, either way.

---

## 14. PR sequence and definition of done

| PR | Content | Done when |
|---|---|---|
| 0 | This plan | Reviewed. Open questions answered or deferred. |
| 1 | Prerequisite refactors (§5) on Vite | Production unchanged. Tests ≥ 212 pass. Store-isolation test added. |
| 1b | Navigation adapter and call-site migration (§6.4) | No behaviour change. Tests and lint green. |
| 2 | Stage A: Next config, SPA host, `build:next`, Netlify staging, CI job, Vite Lighthouse baseline, deployment doc | The staging matrix equals production behaviour. Deployment proof §9.1 items 2 and 5 done. |
| 2s | Server: CORS origins from configuration, plus the staging origin | Unit test. The API is deployed. |
| 3 | B1 prototypes | §6.6 metadata checks. 404 status. Isolation test. §9.1 proof complete. Deployment target recorded. |
| 4–10 | B2–B8 | Each passes its matrix rows plus the full suite |
| 11 | Span tokens (§6.7 Step 2) | Contrast checks pass. Visual review against Figma. |
| 12+ | Span components and the new navigation (Step 3) | Keyboard and axe checks pass. The #402 requirements are verified. |
| 13 | Cutover (§11) | Production smoke test green. Rollback documented. |
| 14 | Stage C cleanup after the window | No Vite or React Router dependencies left. Docs updated. |

**Issue #413 is done** when production serves the Next.js build, every box in the issue is checked with links to evidence (the sign-off record, Lighthouse table and matrix run), the rollback window has closed, and Stage C has merged.

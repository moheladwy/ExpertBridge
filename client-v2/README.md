# ExpertBridge · Client v2

Independent Next.js workspace for [#413](https://github.com/moheladwy/ExpertBridge/issues/413), built on the #462 Span design system. It serves all 27 named routes plus the not-found page (C01–C28), and `/health`. `gallery/` is a separate Next project for design review; it is not the product entry point and must not be published to production. The gallery needs no Firebase credentials, server environment or design-tool login. Release, configuration, CI troubleshooting, deploy and restore steps are in [docs/RELEASE.md](docs/RELEASE.md).

## Run locally

Use Node 22.24.0 and npm 10.9.4 (see `.nvmrc`, `package.json`), on Linux or a machine with checkout symlinks enabled. The gallery links `gallery/public/span` to `public/span` so the final app and gallery serve identical assets. From `client-v2/`:

```sh
npm ci
npm run gallery
```

Open `http://localhost:3413/` for the brand, theme, type and icon catalog, `/components` for the interactive examples and variant matrix and `/navigation` for the responsive header. For an optimized gallery use `npm run gallery:build` then `npm run gallery:start`. For the independent product, copy `.env.example` to `.env.local` and supply only isolated nonproduction settings. Use `npm run dev`, or `npm run build` then `npm run start`. See [P1 setup and evidence](design/P1-local.md) before connecting an API.

## Acceptance checks

```sh
npm run typecheck
npm run lint
npm test
npm run gallery:build
npx playwright install --with-deps chromium --only-shell
npm run test:visual
```

Stop the dev server before browser tests. Playwright starts the production-like gallery on loopback. `test-results/` includes the generated screenshots, not approved goldens. Tests cover asset integrity, tab order, modal focus return, retry/empty and busy states, typed field feedback, repeated announcements, pagination, sorting and interaction behavior. Browser tests exercise the rendered gallery; a fixture marked `inert` is for comparison, not a clickable target. Manual visual and assistive-technology review still applies.

## Handoff and traceability

`design/span-manifest.json` pins the [Span handoff](https://github.com/moheladwy/ExpertBridge/issues/462#issuecomment-7737936393), original ZIP digest, brand/icon node IDs, file paths and digests. `design/figma-children.json` contains the exact set ID, child ID and property names returned by a live Figma read. The live read is reconciled to the handoff by set IDs, counts and properties; it was not a version-history API export. `design/variants.json` maps each child to a unique gallery anchor. The contract test compares these two independently. Keep the original SVGs, Lucide notice, font licenses and handoff files intact. Source CSVs use CRLF by design. The admin rows are design references, not admin or client code. `Verification.json` and `Browser-checks.json` are historical *design* reports, not the current v2 test results.

To update assets, pin the approved Figma version, obtain the approved handoff and a matching set-child readback, verify their digests, replace the changed files and update the manifest, fixture IDs and reviewed diffs together. Check `tokens.json` → `tokens.css` → Tailwind 4 `tailwind.css` and actual contrast in page and modal contexts. `base.css` imports the handoff directly; `fonts.ts` serves the four licensed font families from local npm packages through `next/font`. No copied React implementation, SDK, production data or legacy source alias is required to build the library.

## Component guide

Import `base.css`, `controls.css`, `navigation.css` and `records.css` once at the layout boundary. Components under `src/design-system/` consume data and callbacks, never fetch user records.

| Module | API and intended use |
| --- | --- |
| `identity`, `theme` | `NavigationBrand` chooses the compact mark or full lockup before hydration. `Brand` takes a mark or lockup variant, `Icon` a typed icon name. Give icon-only buttons a text alternative; decorative glyphs remain hidden. Use `ThemeChoice` with the initial theme bootstrap from the gallery layout to avoid flashing the wrong theme. |
| `controls` | `Button` defaults to non-submit. Supply a `loadingLabel` for pending work. `Field` associates errors with the input; its form owns validation and focuses the first invalid input. `Dropdown` supports arrows, typeahead and controlled selection. |
| `controls` | Use `Dialog` with `open`, `onDismiss`, `onConfirm` and explicit labels. Destructive confirmations start on Cancel. `DialogPanel` is the inline specimen, not a modal replacement. Keep `Toast` mounted, update `announcementKey` on repeated messages and reserve urgent delivery for time-critical errors. |
| `navigation` | `Navigation` wraps a single main area. Use `currentPath` and unique links. Phone uses a modal menu, tablet a 288 px primary rail plus secondary menu, desktop full links. `NavLinks` shows the compact strip. `Tabs` uses arrows to move and Enter/Space to select panels; use ordinary links instead for route changes. |
| `records` | `Card` separates its primary action and secondary buttons. `List` accepts a caller-owned cursor. `Table` accepts typed columns and controlled sort/pagination and restacks on phones. `Media` requires meaningful alt text and exposes failure/retry. `Notification` announces unread status in text and accepts the verified destination. |

### Visual review boundaries

The reference sheet pins hover/pressed/focus styles for inspection and reserves the dropdown option area. Actual controls use native interactions. Real error fields can grow to keep draft and message visible. Phone tables deliberately stack rather than shrink into a desktop thumbnail. The gallery-only shelf fixture illustrates shape and aspect ratio; it is not a product photo. Use the per-example Figma links to compare type, colour, spacing and exact source states. Verify keyboard wrapping, return focus, announcements, screen-reader labels, real browser zoom, and long/bidirectional labels before sign-off. Do not equate box-size equality with pixel-perfect rendering or a WCAG certification.

## Review evidence

See [P0 verification](design/P0-review.md) and [fixture measurements](design/P0-variants.csv) for the comparison against the live Figma children. The comparison sheets show the mapped 1× artwork and the browser side by side. [Rendered samples](design/P0-contrast.csv) cover foreground, focus-ring and field-boundary contrast; these are sampled controls, not a site-wide certificate.
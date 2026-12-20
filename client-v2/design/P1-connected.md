# W1 · Connected staging evidence — host decision still open

This is a nonproduction integration result, not a release approval. The origin was `http://localhost:4130` over an SSH tunnel, with a second loopback port `4131` for private storage. The standalone app was built from `90a01c8c` with staging-only public SDK settings. The upload check bundled the working-tree transport separately into a private browser probe, not a shipped media-authoring screen. The product and the separate notification consumer use the staging database, RabbitMQ and Redis. No public staging ingress was created.

## Observed

- A separate Firebase project accepted email/password sign-in. Three synthetic verified accounts were explicitly bound to their issuer and subject. Ordinary API token validation used the staging audience and issuer; no production Firebase configuration or admin credentials were used. The authenticated API login can insert messages and media grants, not provision arbitrary accounts. The standalone notification consumer has its own restricted database role.
- Both participants got HTTP 200 on their own profile, project, message history and inbox. The verified nonparticipant got 200 for its own profile/inbox but 404 on both the project and its chat. Anonymous requests returned 401. A different browser origin was rejected. API and browser use the same origin; cross-origin Netlify access is not enabled.
- Chromium used the sign-in form and rendered persisted history. A participant sent a message; the recipient observed one live copy and a separate notification. After forcing Firebase refresh and dropping both WebSockets, both reconnected, rejoined and received a second send. A fresh browser with WebSocket and EventSource unavailable also loaded the project via SignalR long polling. A second tab restored the same account, then lost private content on sign-out. Switching to the outsider did not expose old history in either tab.
- The guest post returned its visible reply, canonical URL, Open Graph title and `noindex`. The served JS chunks contained staging web settings but no production auth domain or private test-driver markers.
- The real authenticated presign endpoint returned 200 twice. The direct PUTs and controlled GETs returned 200. Chromium compared bytes, decoded a 100-pixel-wide PNG with an Arabic filename and played a WebM past 0.4 seconds. Both test objects and their two pending grants were removed, verified by readback. The read URLs were issued by the storage operator, **not** by a new application GET API. The staging SDK uses HTTP only for the loopback object endpoint behind SSH. Deployed non-loopback origins must use HTTPS.

## Upload integration contract

Supply the configured storage origin, effective signing `cacheControl` and `maxFileSize` (bytes). The API's validation cap still applies independently. Use the same ASCII wire filename and metadata for presign and PUT. `X-Amz-SignedHeaders` can select only the known metadata fields; never forward a bearer, cookies or arbitrary headers to storage. Preserve the original `File` for display. Do not copy deployment policy values from the legacy client.

## Not certified

Google provider configuration and popup handoff reached Google's account selection/sign-in page. No person completed consent. No automated test claims Google login, new-user onboarding or email-action delivery. The earlier isolated TLS restore is not a connected same-authority rollback. The separate Netlify site, fixed HTTPS staging routes, hosting and rollback comparison and host ADR remain open. No production changes are authorized by this evidence.

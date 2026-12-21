# Build context: client-v2 only. The eight public settings are baked into JS (docs/RELEASE.md §2).
FROM node:22.24.0-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --engine-strict --no-audit --no-fund
COPY tsconfig.json next.config.ts postcss.config.mjs ./
COPY src ./src
COPY public ./public
COPY tests/hosting/check-artifact.mjs tests/hosting/check-artifact.mjs
ARG NEXT_PUBLIC_FIREBASE_API_KEY
ARG NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
ARG NEXT_PUBLIC_FIREBASE_APP_ID
ARG NEXT_PUBLIC_FIREBASE_PROJECT_ID
ARG NEXT_PUBLIC_API_URL
# Storage origin in presigned URLs and the API's exact AwsS3__CacheControl / AwsS3__MaxFileSize.
ARG NEXT_PUBLIC_MEDIA_ORIGIN
ARG NEXT_PUBLIC_MEDIA_CACHE_CONTROL
ARG NEXT_PUBLIC_MEDIA_MAX_SIZE
# Set only by tests/hosting/clean-proof.sh: allows its loopback API and reserved storage name.
ARG EB_FIXTURE_BUILD
# EB_RELEASE_BUILD makes next.config.ts reject a missing or malformed setting before compiling.
# EB_FIXTURE_BUILD=1 is only for the isolated, tunnel-only staging stack on loopback origins: it
# keeps the presence and exact-value checks and marks the artifact as never deployable.
ARG EB_FIXTURE_BUILD=
RUN EB_RELEASE_BUILD=1 EB_FIXTURE_BUILD=${EB_FIXTURE_BUILD} SPAN_STANDALONE=1 npm run build && node tests/hosting/check-artifact.mjs

FROM base AS runtime
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --start-period=10s --timeout=4s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(async r=>{if(!r.ok||(await r.json()).status!=='ok')process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]

#!/usr/bin/env bash
# Invoke from client-v2. Build the unchanged Vite tree away from the working copy.
set -euo pipefail
repo=$(git rev-parse --show-toplevel)
work=$(mktemp -d "${TMPDIR:-${RUNNER_TEMP:?set TMPDIR}}/span-proof.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
baseline=$(git rev-parse HEAD:client)
printf 'Vite source tree: %s\n' "$baseline"
git -C "$repo" archive HEAD client | tar -xf - -C "$work"
(
  cd "$work/client"
  npm ci --no-fund --no-audit --ignore-scripts
  env -i PATH="$PATH" HOME="$HOME" TMPDIR="$work" \
    VITE_API_HTTPS_BASE_URL=http://127.0.0.1:3472 VITE_SERVER_URL=http://127.0.0.1:3472 \
    VITE_API_KEY=demo-test-only VITE_PROJECT_ID=demo-expertbridge \
    VITE_AUTH_DOMAIN=demo-expertbridge.firebaseapp.com VITE_APP_ID=demo-test \
    VITE_MESSAGING_SENDER_ID=100 VITE_MEASUREMENT_ID=demo VITE_STORAGE_BUCKET=demo.invalid \
    npm run build
  sha256sum package-lock.json netlify.toml dist/index.html dist/_redirects
  tar -czf ../baseline.tar.gz netlify.toml dist
)
(
  cd "$work"
  sha256sum baseline.tar.gz > baseline.sha256
  sha256sum -c baseline.sha256
  mkdir restored
  tar -xzf baseline.tar.gz -C restored
  diff -qr client/dist restored/dist
)
docker build --iidfile "$work/next.iid" -t eb413-local:proof \
  --build-arg EB_FIXTURE_BUILD=1 \
  --build-arg NEXT_PUBLIC_API_URL=http://127.0.0.1:3472 \
  --build-arg NEXT_PUBLIC_FIREBASE_API_KEY=demo-test-only \
  --build-arg NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-expertbridge \
  --build-arg NEXT_PUBLIC_FIREBASE_APP_ID=demo-test \
  --build-arg NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=demo-expertbridge.firebaseapp.com \
  --build-arg NEXT_PUBLIC_MEDIA_ORIGIN=https://media.example.invalid \
  --build-arg NEXT_PUBLIC_MEDIA_CACHE_CONTROL=public,max-age=31536000 \
  --build-arg NEXT_PUBLIC_MEDIA_MAX_SIZE=157286400 .
PROOF_IMAGE=$(<"$work/next.iid") VITE_DIST="$work/restored/dist" npm run test:hosting

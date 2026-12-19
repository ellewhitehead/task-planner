#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
test_oidc="${TEST_OIDC:-1}"
case "$test_oidc" in
  1) default_database=demo.sqlite ;;
  0)
    : "${GOOGLE_CLIENT_ID:?GOOGLE_CLIENT_ID is required for Google sign-in}"
    : "${GOOGLE_CLIENT_SECRET:?GOOGLE_CLIENT_SECRET is required for Google sign-in}"
    : "${ALLOWLIST:?ALLOWLIST is required for Google sign-in}"
    default_database=google-dev.sqlite
    ;;
  *) echo "TEST_OIDC must be 0 or 1" >&2; exit 1 ;;
esac
NODE_ENV=development TEST_OIDC="$test_oidc" DATABASE_PATH="${DATABASE_PATH:-$default_database}" PUBLIC_URL=http://localhost:5173 \
  node --watch-path=apps/api/src --watch-path=packages/shared --import ./apps/api/node_modules/tsx/dist/loader.mjs apps/api/src/main.ts &
api_pid=$!
trap 'kill "$api_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT TERM
node apps/web/node_modules/vite/bin/vite.js apps/web

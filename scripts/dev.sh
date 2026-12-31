#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
NODE_ENV=development TEST_ACCESS=1 DATABASE_PATH="${DATABASE_PATH:-demo.sqlite}" PUBLIC_URL=http://localhost:5173 \
  node --watch-path=apps/api/src --watch-path=packages/shared --import ./apps/api/node_modules/tsx/dist/loader.mjs apps/api/src/main.ts &
api_pid=$!
trap 'kill "$api_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT TERM
node apps/web/node_modules/vite/bin/vite.js apps/web

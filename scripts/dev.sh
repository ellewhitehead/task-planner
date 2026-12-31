#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

# Both servers run in the background, because the shell only acts on a signal
# straight away while it's in "wait". Vite keeps the terminal for its shortcuts.
pids=""
stop() {
  trap '' HUP INT QUIT TERM
  for pid in $pids; do kill "$pid" 2>/dev/null || true; done
  for pid in $pids; do wait "$pid" 2>/dev/null || true; done
}
trap stop EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 143' TERM

NODE_ENV=development TEST_ACCESS=1 DATABASE_PATH="${DATABASE_PATH:-demo.sqlite}" PUBLIC_URL=http://localhost:5173 \
  node --watch-path=apps/api/src --watch-path=packages/shared --import ./apps/api/node_modules/tsx/dist/loader.mjs apps/api/src/main.ts &
pids="$!"
exec 3<&0
node apps/web/node_modules/vite/bin/vite.js apps/web <&3 3<&- &
web_pid=$!
pids="$pids $web_pid"
wait "$web_pid"

#!/bin/sh
# Tests a built image with the production compose.yml and made-up settings.
# Usage: IMAGE_TAG=<tag> sh scripts/smoke-test.sh
# The image must already exist locally as the one compose.yml names, with that tag.
set -eu
cd "$(dirname "$0")/.."
: "${IMAGE_TAG:?Set IMAGE_TAG to the tag of the image to test}"
export IMAGE_TAG
export PUBLIC_URL=https://tasks.example.com
export ACCESS_TEAM_DOMAIN=example.cloudflareaccess.com
export ACCESS_AUD=smoke-test

compose() {
  docker compose --project-name task-planner-smoke-test --file compose.yml "$@"
}

finish() {
  status=$?
  if [ "$status" -ne 0 ]; then compose logs || true; fi
  compose down --volumes --remove-orphans || true
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT TERM

# Stops here if the image is missing, so that a published one isn't pulled and tested instead.
docker image inspect "$(compose config --images)" >/dev/null

echo "Refuses to start without the Access settings"
container="$(ACCESS_TEAM_DOMAIN='' ACCESS_AUD='' compose run --detach api)"
attempts=30
while [ "$(docker inspect --format '{{.State.Running}}' "$container")" = true ]; do
  attempts=$((attempts - 1))
  if [ "$attempts" -eq 0 ]; then
    echo "It is still running" >&2
    exit 1
  fi
  sleep 1
done
[ "$(docker inspect --format '{{.State.ExitCode}}' "$container")" -ne 0 ]
docker logs "$container" 2>&1 | grep -F "ACCESS_TEAM_DOMAIN and ACCESS_AUD are required"
docker rm "$container" >/dev/null

echo "Becomes healthy with them"
compose up --detach --pull never --wait --wait-timeout 120

echo "Answers as expected"
compose exec -T api node - <<'JS'
const expected = {
  "/healthz": 200,
  "/": 200,
  "/assets/manifest.webmanifest": 200,
  "/api/me": 401,
};
for (const [path, status] of Object.entries(expected)) {
  const response = await fetch(`http://127.0.0.1:3000${path}`);
  console.log(`${path}: ${response.status}`);
  if (response.status !== status) {
    console.error(`Expected ${status}`);
    process.exitCode = 1;
  }
}
JS
echo "Passed"

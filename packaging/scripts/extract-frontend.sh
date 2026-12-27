#!/usr/bin/env bash
set -euo pipefail

. "$(dirname -- "$0")/common.sh"

DEST="${1:-$REPO_ROOT/dist/frontend}"
require_command docker
require_command curl

rm -rf "$DEST"
mkdir -p "$DEST"

docker pull "$FRONTEND_IMAGE" >/dev/null
CONTAINER_ID="$(docker create "$FRONTEND_IMAGE")"
cleanup() {
  docker rm -f "$CONTAINER_ID" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker cp "$CONTAINER_ID:/usr/share/nginx/html/." "$DEST/"
cleanup
trap - EXIT

validate_frontend_dir "$DEST"
printf 'Extracted %s into %s\n' "$FRONTEND_IMAGE" "$DEST"

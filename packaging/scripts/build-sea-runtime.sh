#!/usr/bin/env bash
set -euo pipefail

. "$(dirname -- "$0")/common.sh"

DEST="${1:?usage: build-sea-runtime.sh <destination>}"
require_command docker
require_command tar
require_backend_source_version

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK"
}
trap cleanup EXIT

# Build in an isolated copy because `nest build` deletes the checkout's dist/
# directory, which also holds packaged frontend inputs and package outputs.
SRC="$WORK/src"
mkdir -p "$SRC"
(
  cd "$REPO_ROOT"
  tar \
    --exclude='./.git' \
    --exclude='./node_modules' \
    --exclude='./dist' \
    --exclude='./dist-sea' \
    --exclude='./build' \
    --exclude='./coverage' \
    --exclude='./.env' \
    --exclude='./.env.*' \
    -cf - . | tar -xf - -C "$SRC"
)

docker run --rm \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/console-build-home \
  -e npm_config_cache=/tmp/console-npm-cache \
  -e APP_VERSION="$BACKEND_VERSION" \
  -e SOURCE_COMMIT="$SOURCE_COMMIT" \
  -v "$SRC:/workspace" \
  -w /workspace \
  "$NODE_BUILD_IMAGE" \
  sh -c 'mkdir -p "$HOME" "$npm_config_cache" && npm ci && node --test scripts/*.test.mjs && npm run build:sea'

rm -rf "$DEST"
mkdir -p "$DEST"
cp -a "$SRC/dist-sea/." "$DEST/"
rm -rf "$DEST/deployment"

test -x "$DEST/rustdesk-console"
test -f "$DEST/release-metadata.json"
test -f "$DEST/package.json"
test -f "$DEST/node_modules/sqlite3/build/Release/node_sqlite3.node"
test -d "$DEST/node_modules/sharp"
test -d "$DEST/templates/email"
test -d "$DEST/templates/oidc"

printf 'Prepared SEA runtime for %s (%s) in %s\n' "$BACKEND_VERSION" "$SOURCE_COMMIT" "$DEST"

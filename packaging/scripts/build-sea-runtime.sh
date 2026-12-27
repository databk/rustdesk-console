#!/usr/bin/env bash
set -euo pipefail

. "$(dirname -- "$0")/common.sh"

DEST="${1:?usage: build-sea-runtime.sh <destination>}"
require_command docker
require_command tar

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK"
}
trap cleanup EXIT

# Build in an isolated copy of the selected backend commit because `nest build`
# deletes the checkout's dist/ directory, which also holds packaged frontend
# inputs and package outputs. Packaging helpers always come from the workflow
# checkout, while the backend source is exported at SOURCE_COMMIT.
SRC="$WORK/src"
export_backend_source "$SRC"

docker run --rm \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/console-build-home \
  -e npm_config_cache=/tmp/console-npm-cache \
  -e APP_VERSION="$BACKEND_RUNTIME_VERSION" \
  -e SOURCE_COMMIT="$SOURCE_COMMIT" \
  -v "$SRC:/workspace" \
  -w /workspace \
  "$NODE_BUILD_IMAGE" \
  sh -c 'mkdir -p "$HOME" "$npm_config_cache" && npm ci && node --test scripts/*.test.mjs && if [ "$(node -p "require(\"./package.json\").version")" != "$APP_VERSION" ]; then node -e "const fs=require(\"fs\");const p=JSON.parse(fs.readFileSync(\"package.json\",\"utf8\"));p.version=process.env.APP_VERSION;fs.writeFileSync(\"package.json\",JSON.stringify(p,null,2)+\"\\n\");"; fi && npm run build:sea'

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
grep -Fq "\"version\":\"$BACKEND_RUNTIME_VERSION\"" "$DEST/release-metadata.json"
grep -Fq "\"sourceCommit\":\"$SOURCE_COMMIT\"" "$DEST/release-metadata.json"

printf 'Prepared SEA runtime for %s (%s) in %s\n' "$BACKEND_RUNTIME_VERSION" "$SOURCE_COMMIT" "$DEST"

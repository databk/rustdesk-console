#!/usr/bin/env bash
set -euo pipefail

. "$(dirname -- "$0")/../scripts/common.sh"

usage() {
  echo "usage: $0 <x86_64|armv8> <output-dir> [frontend-dir]" >&2
  exit 1
}

[ "$#" -ge 2 ] || usage
PKG_ARCH="$1"
OUT_DIR="$2"
FRONTEND_DIR="${3:-${FRONTEND_DIR:-}}"

case "$PKG_ARCH" in
  x86_64)
    NODE_ARCH="x64"
    HOST_ARCHES="x86_64 amd64"
    ;;
  armv8)
    NODE_ARCH="arm64"
    HOST_ARCHES="aarch64 arm64"
    ;;
  *) usage ;;
esac

require_command docker
HOST_ARCH="$(uname -m)"
host_match=false
for candidate in $HOST_ARCHES; do
  if [ "$HOST_ARCH" = "$candidate" ]; then
    host_match=true
  fi
done
if [ "$host_match" != true ]; then
  echo "Building $PKG_ARCH packages requires a matching $PKG_ARCH build host (found $HOST_ARCH)." >&2
  exit 1
fi

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK"
}
trap cleanup EXIT

if [ -z "$FRONTEND_DIR" ]; then
  FRONTEND_DIR="$WORK/frontend"
  bash "$PACKAGING_DIR/scripts/extract-frontend.sh" "$FRONTEND_DIR"
fi
validate_frontend_dir "$FRONTEND_DIR"

SRC="$WORK/src"
export_backend_source "$SRC"

RUNTIME_OUT="$WORK/runtime-out"
mkdir -p "$RUNTIME_OUT"

docker run --rm \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/console-build-home \
  -e npm_config_cache=/tmp/console-npm-cache \
  -e APP_VERSION="$BACKEND_RUNTIME_VERSION" \
  -e SOURCE_COMMIT="$SOURCE_COMMIT" \
  -e TARGET_NODE_ARCH="$NODE_ARCH" \
  -v "$SRC:/src:ro" \
  -v "$RUNTIME_OUT:/out" \
  "$SYNOLOGY_NODE_BUILD_IMAGE" \
  bash -eu -o pipefail -c '
    mkdir -p "$HOME" "$npm_config_cache" /tmp/console-build
    cd /tmp/console-build
    (cd /src && tar --exclude=./.git --exclude=./node_modules --exclude=./dist \
      --exclude=./dist-sea --exclude=./coverage -cf - .) | tar -xf -
    test "$(node -p process.arch)" = "$TARGET_NODE_ARCH"

    npm ci
    npm run build

    rm -rf node_modules
    npm ci --omit=dev
    # sqlite3 prebuilt binaries can require a newer glibc than bookworm; build
    # the native addon against the container baseline instead.
    npm rebuild sqlite3 --build-from-source

    test -f dist/main.js
    test -d dist/modules/email/templates
    test -d dist/modules/oidc/templates
    test -f network/tcp-observation.js
    test -f node_modules/sqlite3/build/Release/node_sqlite3.node
    test -d node_modules/sharp
    node dist/main.js self-test

    rm -rf /out/*
    mkdir -p /out/runtime/network
    cp -a dist /out/runtime/dist
    cp network/tcp-observation.js /out/runtime/network/tcp-observation.js
    cp -a node_modules /out/runtime/node_modules
    if [ "$(node -p "require(\"./package.json\").version")" != "$APP_VERSION" ]; then
      node -e "const fs=require(\"fs\");const p=JSON.parse(fs.readFileSync(\"package.json\",\"utf8\"));p.version=process.env.APP_VERSION;fs.writeFileSync(\"package.json\",JSON.stringify(p,null,2)+\"\\n\");"
    fi
    cp package.json /out/runtime/package.json
    printf "{\"version\":\"%s\",\"sourceCommit\":\"%s\"}\n" \
      "$APP_VERSION" "$SOURCE_COMMIT" > /out/runtime/release-metadata.json
  '

grep -Fq "\"version\":\"$BACKEND_RUNTIME_VERSION\"" "$RUNTIME_OUT/runtime/release-metadata.json"
grep -Fq "\"sourceCommit\":\"$SOURCE_COMMIT\"" "$RUNTIME_OUT/runtime/release-metadata.json"

TARGET="$WORK/target"
mkdir -p \
  "$TARGET/app/images" \
  "$TARGET/share/rustdesk-console"
cp -a "$RUNTIME_OUT/runtime/." "$TARGET/share/rustdesk-console/"
mkdir -p "$TARGET/share/rustdesk-console/public"
cp -a "$FRONTEND_DIR/." "$TARGET/share/rustdesk-console/public/"

install -m 0644 "$PACKAGING_DIR/synology/target/app/config" \
  "$TARGET/app/config"
install -m 0644 "$PACKAGING_DIR/synology/target/app/rustdesk-console.sc" \
  "$TARGET/app/rustdesk-console.sc"
install -m 0644 "$PACKAGING_DIR/synology/target/backend.env" \
  "$TARGET/share/rustdesk-console/backend.env"

for size in 16 24 32 48 64 72 256; do
  install -m 0644 \
    "$PACKAGING_DIR/synology/icons/rustdesk-console-${size}.png" \
    "$TARGET/app/images/rustdesk-console-${size}.png"
done

find "$TARGET" -type d -exec chmod 0755 {} +
find "$TARGET" -type f -exec chmod 0644 {} +

OUTER="$WORK/outer"
mkdir -p "$OUTER/conf" "$OUTER/scripts"
install -m 0644 "$PACKAGING_DIR/synology/conf/PKG_DEPS" "$OUTER/conf/PKG_DEPS"
install -m 0644 "$PACKAGING_DIR/synology/conf/privilege" "$OUTER/conf/privilege"
install -m 0644 "$PACKAGING_DIR/synology/conf/resource" "$OUTER/conf/resource"
install -m 0755 "$PACKAGING_DIR/synology/scripts/start-stop-status" \
  "$OUTER/scripts/start-stop-status"
install -m 0755 "$PACKAGING_DIR/synology/scripts/postinst" "$OUTER/scripts/postinst"
install -m 0755 "$PACKAGING_DIR/synology/scripts/postupgrade" \
  "$OUTER/scripts/postupgrade"
install -m 0755 "$PACKAGING_DIR/synology/scripts/preuninst" \
  "$OUTER/scripts/preuninst"
install -m 0755 "$PACKAGING_DIR/synology/scripts/postuninst" \
  "$OUTER/scripts/postuninst"
install -m 0644 "$PACKAGING_DIR/synology/scripts/service-setup.sh" \
  "$OUTER/scripts/service-setup.sh"
install -m 0644 "$PACKAGING_DIR/assets/icon-64.png" "$OUTER/PACKAGE_ICON.PNG"
install -m 0644 "$PACKAGING_DIR/assets/icon-256.png" "$OUTER/PACKAGE_ICON_256.PNG"

sed \
  -e "s/@VERSION@/$PACKAGE_VERSION/g" \
  -e "s/@ARCH@/$PKG_ARCH/g" \
  "$PACKAGING_DIR/synology/INFO.in" > "$OUTER/INFO"
chmod 0644 "$OUTER/INFO"

tar -C "$TARGET" \
  --owner=0 --group=0 --numeric-owner \
  -czf "$OUTER/package.tgz" app share

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
SPK="$OUT_DIR/rustdesk-console-${PKG_ARCH}-${PACKAGE_VERSION}-0001.spk"
(
  cd "$OUTER"
  tar --owner=0 --group=0 --numeric-owner -cf "$SPK" \
    INFO package.tgz PACKAGE_ICON.PNG PACKAGE_ICON_256.PNG conf scripts
)

printf 'Built %s\n' "$SPK"

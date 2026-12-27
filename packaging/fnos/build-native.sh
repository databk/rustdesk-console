#!/usr/bin/env bash
set -euo pipefail

. "$(dirname -- "$0")/../scripts/common.sh"

usage() {
  echo "usage: $0 <x86|arm> <output-dir> [frontend-dir]" >&2
  exit 1
}

[ "$#" -ge 2 ] || usage
FNOS_PLATFORM="$1"
OUT_DIR="$2"
FRONTEND_DIR="${3:-${FRONTEND_DIR:-}}"

case "$FNOS_PLATFORM" in
  x86)
    SEA_ARCH="x64"
    FNPACK_ARCH="amd64"
    HOST_ARCHES="x86_64 amd64"
    ;;
  arm)
    SEA_ARCH="arm64"
    FNPACK_ARCH="arm"
    HOST_ARCHES="aarch64 arm64"
    ;;
  *) usage ;;
esac

require_command docker
require_command python3
HOST_ARCH="$(uname -m)"
host_match=false
for candidate in $HOST_ARCHES; do
  if [ "$HOST_ARCH" = "$candidate" ]; then
    host_match=true
  fi
done
if [ "$host_match" != true ]; then
  echo "Building fnOS Native $FNOS_PLATFORM packages requires a matching build host (found $HOST_ARCH)." >&2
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

SEA_DIR="$WORK/sea"
bash "$PACKAGING_DIR/scripts/build-sea-runtime.sh" "$SEA_DIR"

python3 - "$SEA_DIR/build-info.json" "$BACKEND_RUNTIME_VERSION" "$SOURCE_COMMIT" "$SEA_ARCH" <<'PY'
import json
import sys

path, version, commit, arch = sys.argv[1:]
with open(path, encoding="utf-8") as stream:
    info = json.load(stream)
expected = {
    "component": "backend",
    "version": version,
    "sourceCommit": commit,
    "bundleFormat": 1,
    "platform": "linux",
    "arch": arch,
    "libc": "glibc",
}
for key, value in expected.items():
    if info.get(key) != value:
        raise SystemExit(
            f"Unexpected build-info.json field {key}: {info.get(key)!r} != {value!r}"
        )
PY

FNPACK="$WORK/fnpack"
download_fnpack "$FNPACK_ARCH" "$FNPACK"

PKG_DIR="$WORK/rustdesk-console"
mkdir -p "$PKG_DIR"
cp -a "$PACKAGING_DIR/fnos/native/template/." "$PKG_DIR/"

sed \
  -e "s/@FNOS_VERSION@/$FNOS_VERSION/g" \
  -e "s/@PLATFORM@/$FNOS_PLATFORM/g" \
  "$PACKAGING_DIR/fnos/native/template/manifest" > "$PKG_DIR/manifest"

mkdir -p \
  "$PKG_DIR/wizard" \
  "$PKG_DIR/app/ui/images" \
  "$PKG_DIR/app/backend" \
  "$PKG_DIR/app/public"
cp -a "$SEA_DIR/." "$PKG_DIR/app/backend/"
cp -a "$FRONTEND_DIR/." "$PKG_DIR/app/public/"

install -m 0644 "$PACKAGING_DIR/assets/icon-64.png" "$PKG_DIR/ICON.PNG"
install -m 0644 "$PACKAGING_DIR/assets/icon-256.png" "$PKG_DIR/ICON_256.PNG"
install -m 0644 "$PACKAGING_DIR/assets/icon-64.png" \
  "$PKG_DIR/app/ui/images/icon_64.png"
install -m 0644 "$PACKAGING_DIR/assets/icon-256.png" \
  "$PKG_DIR/app/ui/images/icon_256.png"

chmod 0755 "$PKG_DIR"/cmd/*

find "$PKG_DIR" -type d -exec chmod 0755 {} +
find "$PKG_DIR" -type f -exec chmod 0644 {} +
chmod 0755 "$PKG_DIR"/cmd/*
chmod 0755 "$PKG_DIR/app/backend/rustdesk-console"

FNPACK_OUT="$WORK/fnpack-output"
mkdir -p "$FNPACK_OUT"
(
  cd "$FNPACK_OUT"
  "$FNPACK" build --nosign --directory "$PKG_DIR"
)

mapfile -t BUILT < <(find "$WORK" -type f -name '*.fpk' -print)
if [ "${#BUILT[@]}" -ne 1 ]; then
  echo "Expected exactly one fnpack output, found ${#BUILT[@]}" >&2
  printf '  %s\n' "${BUILT[@]}" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
TARGET_FPK="$OUT_DIR/rustdesk-console-fnos-native-${FNOS_PLATFORM}-${PACKAGE_VERSION}.fpk"
mv -f "${BUILT[0]}" "$TARGET_FPK"

printf 'Built %s (unsigned; not for publishing)\n' "$TARGET_FPK"

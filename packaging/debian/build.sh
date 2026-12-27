#!/usr/bin/env bash
set -euo pipefail

. "$(dirname -- "$0")/../scripts/common.sh"

usage() {
  echo "usage: $0 <amd64|arm64> <output-dir> [frontend-dir]" >&2
  exit 1
}

[ "$#" -ge 2 ] || usage
DEB_ARCH="$1"
OUT_DIR="$2"
FRONTEND_DIR="${3:-${FRONTEND_DIR:-}}"

case "$DEB_ARCH" in
  amd64) SEA_ARCH="x64" ;;
  arm64) SEA_ARCH="arm64" ;;
  *) usage ;;
esac

require_command dpkg-deb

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

require_command python3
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

metadata="$SEA_DIR/release-metadata.json"
grep -Fq "\"version\":\"$BACKEND_RUNTIME_VERSION\"" "$metadata"
grep -Fq "\"sourceCommit\":\"$SOURCE_COMMIT\"" "$metadata"

# The SEA runtime is built in node:24-bookworm. Reject native ELF files that
# would silently require a newer glibc than the Debian bookworm baseline.
GLIBC_BASELINE="2.36"
if command -v readelf >/dev/null 2>&1; then
  symbol_tool=(readelf --version-info)
elif command -v objdump >/dev/null 2>&1; then
  symbol_tool=(objdump -T)
else
  echo "readelf or objdump is required to verify the glibc baseline" >&2
  exit 1
fi

checked_elf=0
while IFS= read -r -d '' file; do
  [ "$(od -An -N4 -tx1 "$file" | tr -d ' \n')" = "7f454c46" ] || continue
  checked_elf=$((checked_elf + 1))
  max_glibc="$(
    "${symbol_tool[@]}" "$file" 2>/dev/null \
      | sed -n 's/.*GLIBC_\([0-9][0-9]*\(\.[0-9][0-9]*\)*\).*/\1/p' \
      | sort -V \
      | tail -n 1
  )"
  if [ -n "$max_glibc" ]; then
    newest="$(printf '%s\n%s\n' "$GLIBC_BASELINE" "$max_glibc" | sort -V | tail -n 1)"
    if [ "$newest" != "$GLIBC_BASELINE" ]; then
      echo "$file requires GLIBC_$max_glibc, newer than GLIBC_$GLIBC_BASELINE" >&2
      exit 1
    fi
  fi
done < <(find "$SEA_DIR" -type f -print0)

if [ "$checked_elf" -eq 0 ]; then
  echo "No ELF files found in SEA runtime; refusing to package" >&2
  exit 1
fi

STAGE="$WORK/pkg"
mkdir -p \
  "$STAGE/DEBIAN" \
  "$STAGE/etc/rustdesk-console" \
  "$STAGE/usr/lib/rustdesk-console/backend" \
  "$STAGE/usr/lib/rustdesk-console/public" \
  "$STAGE/usr/lib/systemd/system" \
  "$STAGE/usr/share/doc/rustdesk-console"

cp -a "$SEA_DIR/." "$STAGE/usr/lib/rustdesk-console/backend/"
cp -a "$FRONTEND_DIR/." "$STAGE/usr/lib/rustdesk-console/public/"

install -m 0600 "$PACKAGING_DIR/debian/backend.env" \
  "$STAGE/etc/rustdesk-console/backend.env"
install -m 0644 "$PACKAGING_DIR/debian/rustdesk-console.service" \
  "$STAGE/usr/lib/systemd/system/rustdesk-console.service"
install -m 0644 "$PACKAGING_DIR/debian/copyright" \
  "$STAGE/usr/share/doc/rustdesk-console/copyright"
install -m 0644 "$PACKAGING_DIR/debian/conffiles" "$STAGE/DEBIAN/conffiles"
install -m 0755 "$PACKAGING_DIR/debian/postinst" "$STAGE/DEBIAN/postinst"
install -m 0755 "$PACKAGING_DIR/debian/prerm" "$STAGE/DEBIAN/prerm"
install -m 0755 "$PACKAGING_DIR/debian/postrm" "$STAGE/DEBIAN/postrm"

find "$STAGE/usr/lib/rustdesk-console" -type d -exec chmod 0755 {} +
find "$STAGE/usr/lib/rustdesk-console" -type f -exec chmod 0644 {} +
chmod 0755 "$STAGE/usr/lib/rustdesk-console/backend/rustdesk-console"

INSTALLED_SIZE="$(du -sk "$STAGE" | cut -f 1)"
sed \
  -e "s/@VERSION@/$PACKAGE_VERSION/g" \
  -e "s/@ARCH@/$DEB_ARCH/g" \
  -e "s/@INSTALLED_SIZE@/$INSTALLED_SIZE/g" \
  "$PACKAGING_DIR/debian/control.in" > "$STAGE/DEBIAN/control"
chmod 0644 "$STAGE/DEBIAN/control"

(
  cd "$STAGE"
  # Conffiles are tracked separately by dpkg and must not appear in md5sums.
  find etc usr -type f ! -path 'etc/rustdesk-console/backend.env' -print0 \
    | LC_ALL=C sort -z \
    | xargs -0 md5sum
) > "$STAGE/DEBIAN/md5sums"
chmod 0644 "$STAGE/DEBIAN/md5sums"

mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"
DEB_FILE="$OUT_DIR/rustdesk-console_${PACKAGE_VERSION}_${DEB_ARCH}.deb"
dpkg-deb --root-owner-group --build "$STAGE" "$DEB_FILE" >/dev/null

printf 'Built %s\n' "$DEB_FILE"

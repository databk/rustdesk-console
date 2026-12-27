#!/usr/bin/env bash
# Shared build helpers for the standalone packaging workflow.
set -euo pipefail

PACKAGING_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd -- "$PACKAGING_DIR/.." && pwd)"

PACKAGE_VERSION="$(head -n 1 "$PACKAGING_DIR/VERSION" 2>/dev/null | tr -d '\r' || true)"
if ! printf '%s' "$PACKAGE_VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then
  echo "Unable to read a stable semantic version from $PACKAGING_DIR/VERSION" >&2
  exit 1
fi

SOURCE_COMMIT="${SOURCE_COMMIT:-$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true)}"
if ! printf '%s' "$SOURCE_COMMIT" | grep -Eq '^[a-f0-9]{40}$'; then
  echo "SOURCE_COMMIT must be a full 40-character commit hash" >&2
  exit 1
fi

# Pinned runtime and frontend images. Update both the tag and digest together.
BACKEND_VERSION="1.15.0"
BACKEND_IMAGE="databk/rustdesk-console:${BACKEND_VERSION}@sha256:1470c0b11bb90a373c5e275296911d2054ea73f6ff3d69d922ceeca158af28e2"
FRONTEND_VERSION="1.10.0"
FRONTEND_IMAGE="databk/rustdesk-console-web:${FRONTEND_VERSION}@sha256:3fa15724984f3dd6dae44cdb4f2a2c7b0e05baf23d06c2b8113d75057488352b"

NODE_BUILD_IMAGE="node:24-bookworm"
SYNOLOGY_NODE_BUILD_IMAGE="node:26-bookworm"

FNPACK_VERSION="1.3.4"
FNPACK_URL_AMD64="https://static2.fnnas.com/fnpack/fnpack-${FNPACK_VERSION}-linux-amd64"
FNPACK_SHA256_AMD64="f1c8579c161b4dea79cbe193343a32a52b238a77312c73ade7672880408a0269"
FNPACK_URL_ARM="https://static2.fnnas.com/fnpack/fnpack-${FNPACK_VERSION}-linux-arm"
FNPACK_SHA256_ARM="443a8020576e415f753f1e9ef672ab168b00c9de8530f50d25fd8707797190ce"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Required command not found: $1" >&2
    exit 1
  fi
}

ROOT_BACKEND_VERSION="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$REPO_ROOT/package.json" 2>/dev/null | head -n 1 || true)"

require_backend_source_version() {
  if [ -z "${ROOT_BACKEND_VERSION:-}" ] || [ "$ROOT_BACKEND_VERSION" != "$BACKEND_VERSION" ]; then
    echo "packaging pins backend ${BACKEND_VERSION}, but package.json is ${ROOT_BACKEND_VERSION:-missing};" >&2
    echo "update packaging/scripts/common.sh and the pinned image references in the same change." >&2
    exit 1
  fi
}

validate_frontend_dir() {
  local dir="$1"
  local name
  for name in index.html system-update-health.json release-metadata.json; do
    if [ ! -f "$dir/$name" ]; then
      echo "Frontend extraction is missing $dir/$name" >&2
      exit 1
    fi
  done
  if [ ! -d "$dir/assets" ]; then
    echo "Frontend extraction is missing $dir/assets" >&2
    exit 1
  fi
}

download_verified() {
  local url="$1"
  local sha256="$2"
  local destination="$3"
  curl -fsSL --retry 3 --proto '=https' "$url" -o "$destination"
  printf '%s  %s\n' "$sha256" "$destination" | sha256sum -c -
}

download_fnpack() {
  local arch="$1"
  local destination="$2"
  case "$arch" in
    amd64)
      download_verified "$FNPACK_URL_AMD64" "$FNPACK_SHA256_AMD64" "$destination"
      ;;
    arm)
      download_verified "$FNPACK_URL_ARM" "$FNPACK_SHA256_ARM" "$destination"
      ;;
    *)
      echo "Unsupported fnpack architecture: $arch" >&2
      exit 1
      ;;
  esac
  chmod 0755 "$destination"
}

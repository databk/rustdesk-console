#!/usr/bin/env bash
# Shared build helpers for the standalone packaging workflow.
set -euo pipefail

PACKAGING_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_ROOT="$(cd -- "$PACKAGING_DIR/.." && pwd)"

STABLE_VERSION_RE='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Required command not found: $1" >&2
    exit 1
  fi
}

require_env() {
  local name="$1"
  if [ -z "${!name:-}" ]; then
    echo "Environment variable $name is required for standalone package builds" >&2
    exit 1
  fi
}

validate_stable_version() {
  local label="$1"
  local version="${2:-}"
  if ! printf '%s' "$version" | grep -Eq "$STABLE_VERSION_RE"; then
    echo "$label must be a stable semantic version (for example 1.15.0), got: ${version:-<empty>}" >&2
    exit 1
  fi
}

validate_package_version() {
  local version="$1"
  local segment
  local -a segments
  if ! printf '%s' "$version" | grep -Eq '^[0-9]+([._-][0-9]+)*$'; then
    echo "Package version must contain only numeric segments separated by '.', '-' or '_': $version" >&2
    exit 1
  fi
  IFS='._-' read -r -a segments <<< "$version"
  for segment in "${segments[@]}"; do
    if [ "${#segment}" -gt 10 ] || [ "$((10#$segment))" -gt 2147483647 ]; then
      echo "Package version segment exceeds the 2147483647 platform limit: $segment" >&2
      exit 1
    fi
  done
}

validate_fnos_version() {
  local version="$1"
  if ! printf '%s' "$version" | grep -Eq '^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}(-[0-9]{1,6})?$'; then
    echo "fnOS package version must use x.y.z or x.y.z-r with at most 6 digits per component: $version" >&2
    exit 1
  fi
}

validate_pinned_image() {
  local name="$1"
  local image="$2"
  local tag="$3"
  local prefix digest
  prefix="${name}:${tag}@sha256:"
  case "$image" in
    "${prefix}"*)
      digest="${image#"$prefix"}"
      ;;
    *)
      echo "$name image must be pinned as ${name}:${tag}@sha256:<64 lowercase hex characters>, got: ${image:-<empty>}" >&2
      exit 1
      ;;
  esac
  if ! printf '%s' "$digest" | grep -Eq '^[a-f0-9]{64}$'; then
    echo "$name image digest is invalid: ${image:-<empty>}" >&2
    exit 1
  fi
}

SOURCE_COMMIT="${SOURCE_COMMIT:-}"
if [ -z "$SOURCE_COMMIT" ]; then
  SOURCE_COMMIT="$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || true)"
fi
if ! printf '%s' "$SOURCE_COMMIT" | grep -Eq '^[a-f0-9]{40}$'; then
  echo "SOURCE_COMMIT must be a full 40-character commit hash, got: ${SOURCE_COMMIT:-<empty>}" >&2
  exit 1
fi

# Package releases derive their version from the backend and frontend versions.
require_env PACKAGE_CHANNEL
require_env BACKEND_VERSION
require_env FRONTEND_VERSION
require_env BACKEND_IMAGE
require_env FRONTEND_IMAGE

validate_stable_version BACKEND_VERSION "$BACKEND_VERSION"
validate_stable_version FRONTEND_VERSION "$FRONTEND_VERSION"

NIGHTLY_DATE="${NIGHTLY_DATE:-}"
case "$PACKAGE_CHANNEL" in
  stable)
    expected_package_version="${BACKEND_VERSION}-${FRONTEND_VERSION}"
    if [ -n "${PACKAGE_VERSION:-}" ] && [ "$PACKAGE_VERSION" != "$expected_package_version" ]; then
      echo "Stable PACKAGE_VERSION must be ${expected_package_version}, got: $PACKAGE_VERSION" >&2
      exit 1
    fi
    PACKAGE_VERSION="$expected_package_version"
    PACKAGE_TAG="packages-${PACKAGE_VERSION}"
    NIGHTLY_DATE=""
    BACKEND_RUNTIME_VERSION="$BACKEND_VERSION"
    IFS='.' read -r frontend_major frontend_minor frontend_patch <<< "$FRONTEND_VERSION"
    if [ "$((10#$frontend_major))" -gt 99 ] \
      || [ "$((10#$frontend_minor))" -gt 99 ] \
      || [ "$((10#$frontend_patch))" -gt 99 ]; then
      echo "FRONTEND_VERSION components must be 0-99 to encode the fnOS package version: $FRONTEND_VERSION" >&2
      exit 1
    fi
    FNOS_VERSION="${BACKEND_VERSION}-$((10#$frontend_major * 10000 + 10#$frontend_minor * 100 + 10#$frontend_patch))"
    backend_image_tag="$BACKEND_VERSION"
    frontend_image_tag="$FRONTEND_VERSION"
    ;;
  nightly)
    if [ -z "$NIGHTLY_DATE" ]; then
      if [ -n "${PACKAGE_VERSION:-}" ]; then
        case "$PACKAGE_VERSION" in
          "${BACKEND_VERSION}-${FRONTEND_VERSION}."*)
            NIGHTLY_DATE="${PACKAGE_VERSION#"${BACKEND_VERSION}-${FRONTEND_VERSION}."}"
            ;;
          *)
            echo "Nightly PACKAGE_VERSION must be ${BACKEND_VERSION}-${FRONTEND_VERSION}.YYYYMMDD, got: $PACKAGE_VERSION" >&2
            exit 1
            ;;
        esac
      else
        NIGHTLY_DATE="$(date -u +%Y%m%d)"
      fi
    fi
    if ! printf '%s' "$NIGHTLY_DATE" | grep -Eq '^[0-9]{8}$'; then
      echo "NIGHTLY_DATE must use YYYYMMDD digits, got: $NIGHTLY_DATE" >&2
      exit 1
    fi
    expected_package_version="${BACKEND_VERSION}-${FRONTEND_VERSION}.${NIGHTLY_DATE}"
    if [ -n "${PACKAGE_VERSION:-}" ] && [ "$PACKAGE_VERSION" != "$expected_package_version" ]; then
      echo "Nightly PACKAGE_VERSION must be ${expected_package_version}, got: $PACKAGE_VERSION" >&2
      exit 1
    fi
    PACKAGE_VERSION="$expected_package_version"
    PACKAGE_TAG="packages-nightly"
    BACKEND_RUNTIME_VERSION="${BACKEND_VERSION}-nightly.${NIGHTLY_DATE}"
    FNOS_VERSION="${BACKEND_VERSION}-${NIGHTLY_DATE:2:6}"
    backend_image_tag="nightly"
    frontend_image_tag="nightly"
    ;;
  *)
    echo "PACKAGE_CHANNEL must be 'stable' or 'nightly', got: ${PACKAGE_CHANNEL:-<empty>}" >&2
    exit 1
    ;;
esac

validate_package_version "$PACKAGE_VERSION"
validate_fnos_version "$FNOS_VERSION"
validate_pinned_image "databk/rustdesk-console" "$BACKEND_IMAGE" "$backend_image_tag"
validate_pinned_image "databk/rustdesk-console-web" "$FRONTEND_IMAGE" "$frontend_image_tag"

export SOURCE_COMMIT PACKAGE_CHANNEL BACKEND_VERSION FRONTEND_VERSION BACKEND_IMAGE FRONTEND_IMAGE
export PACKAGE_VERSION PACKAGE_TAG NIGHTLY_DATE BACKEND_RUNTIME_VERSION FNOS_VERSION

# Pinned build tooling. The official backend/frontend images and their digests
# are supplied by the packaging workflow after resolving the requested release.
NODE_BUILD_IMAGE="node:24-bookworm"
SYNOLOGY_NODE_BUILD_IMAGE="node:26-bookworm"

FNPACK_VERSION="1.3.4"
FNPACK_URL_AMD64="https://static2.fnnas.com/fnpack/fnpack-${FNPACK_VERSION}-linux-amd64"
FNPACK_SHA256_AMD64="f1c8579c161b4dea79cbe193343a32a52b238a77312c73ade7672880408a0269"
FNPACK_URL_ARM="https://static2.fnnas.com/fnpack/fnpack-${FNPACK_VERSION}-linux-arm"
FNPACK_SHA256_ARM="443a8020576e415f753f1e9ef672ab168b00c9de8530f50d25fd8707797190ce"

ROOT_BACKEND_VERSION=""
require_backend_source_version() {
  local version
  if ! git -C "$REPO_ROOT" cat-file -e "${SOURCE_COMMIT}^{commit}" 2>/dev/null; then
    echo "SOURCE_COMMIT ${SOURCE_COMMIT} is not available in $REPO_ROOT; fetch the backend source commit first" >&2
    exit 1
  fi
  version="$(git -C "$REPO_ROOT" show "${SOURCE_COMMIT}:package.json" 2>/dev/null \
    | sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' \
    | head -n 1 || true)"
  if [ -z "$version" ] || [ "$version" != "$BACKEND_VERSION" ]; then
    echo "Backend commit ${SOURCE_COMMIT} has package.json version ${version:-missing}, expected ${BACKEND_VERSION}" >&2
    exit 1
  fi
  ROOT_BACKEND_VERSION="$version"
}

require_backend_source_version

export_backend_source() {
  local destination="$1"
  require_command git
  require_command tar
  rm -rf "$destination"
  mkdir -p "$destination"
  git -C "$REPO_ROOT" archive --format=tar "$SOURCE_COMMIT" | tar -xf - -C "$destination"
}

validate_frontend_dir() {
  local dir="$1"
  local name
  for name in index.html system-update-health.json release-metadata.json; do
    if [ ! -s "$dir/$name" ]; then
      echo "Frontend files are missing or empty: $dir/$name" >&2
      exit 1
    fi
  done
  if ! find "$dir" -maxdepth 2 -type f \( -name '*.js' -o -name '*.css' \) -print -quit \
    | grep -q .; then
    echo "Frontend files are missing JavaScript/CSS assets in $dir" >&2
    exit 1
  fi
  require_command python3
  python3 - "$dir/release-metadata.json" "$FRONTEND_VERSION" "${FRONTEND_SOURCE_COMMIT:-}" <<'PY'
import json
import re
import sys

path, expected_version, expected_commit = sys.argv[1:]
with open(path, encoding="utf-8") as stream:
    metadata = json.load(stream)
version = metadata.get("version")
if version != expected_version:
    raise SystemExit(
        f"Frontend release-metadata.json has version {version!r}, expected {expected_version!r}"
    )
commit = metadata.get("sourceCommit")
if not isinstance(commit, str) or not re.fullmatch(r"[a-f0-9]{40}", commit):
    raise SystemExit(
        f"Frontend release-metadata.json has invalid sourceCommit: {commit!r}"
    )
if expected_commit and commit != expected_commit:
    raise SystemExit(
        f"Frontend release-metadata.json has sourceCommit {commit}, expected {expected_commit}"
    )
PY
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

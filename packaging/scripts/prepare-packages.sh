#!/usr/bin/env bash
# Resolve package release inputs, pin official images, and prepare metadata.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PACKAGING_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd -- "$PACKAGING_DIR/.." && pwd)"

STABLE_VERSION_RE='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
BACKEND_REPO="databk/rustdesk-console"
FRONTEND_REPO="databk/rustdesk-console-web"

fail() {
  echo "$*" >&2
  exit 1
}

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    fail "Required command not found: $1"
  fi
}

validate_stable_version() {
  local label="$1"
  local version="${2:-}"
  if ! printf '%s' "$version" | grep -Eq "$STABLE_VERSION_RE"; then
    fail "$label must be a stable semantic version (for example 1.15.0), got: ${version:-<empty>}"
  fi
}

validate_commit() {
  local label="$1"
  local commit="${2:-}"
  if ! printf '%s' "$commit" | grep -Eq '^[a-f0-9]{40}$'; then
    fail "$label must be a full 40-character commit hash, got: ${commit:-<empty>}"
  fi
}

for command in curl gh git jq sha256sum tar; do
  require_command "$command"
done

for name in GH_TOKEN GITHUB_REPOSITORY GITHUB_REF GITHUB_OUTPUT; do
  if [ -z "${!name:-}" ]; then
    fail "Environment variable $name is required"
  fi
done

if [ "$GITHUB_REF" != "refs/heads/main" ]; then
  fail "Packages workflow must run from refs/heads/main, got: $GITHUB_REF"
fi

CHANNEL="${CHANNEL:-}"
case "$CHANNEL" in
  stable|nightly) ;;
  *) fail "CHANNEL must be 'stable' or 'nightly', got: ${CHANNEL:-<empty>}" ;;
esac
FORCE_NIGHTLY="${FORCE_NIGHTLY:-false}"

WORK="$(mktemp -d)"
cleanup() {
  rm -rf "$WORK"
}
trap cleanup EXIT

FRONTEND_DIR="$REPO_ROOT/dist/frontend"
META_DIR="$REPO_ROOT/dist/release-metadata"
rm -rf "$FRONTEND_DIR" "$META_DIR"
mkdir -p "$FRONTEND_DIR" "$META_DIR"

validate_official_release() {
  local repo="$1"
  local version="$2"
  local release_json
  if ! release_json="$(gh api "repos/${repo}/releases/tags/${version}" 2>/dev/null)"; then
    fail "No GitHub Release found for ${repo}@${version}"
  fi
  if ! printf '%s' "$release_json" \
    | jq -e --arg version "$version" \
      '.draft == false and .prerelease == false and .tag_name == $version' >/dev/null; then
    fail "Release ${repo}@${version} is draft, prerelease, or has a different tag"
  fi
}

resolve_remote_tag_commit() {
  local repo="$1"
  local tag="$2"
  local label="$3"
  local output commit
  if ! output="$(git ls-remote "https://github.com/${repo}.git" \
    "refs/tags/${tag}" "refs/tags/${tag}^{}")"; then
    fail "Failed to query remote tags for ${repo}"
  fi
  commit="$(printf '%s\n' "$output" | awk -v ref="refs/tags/${tag}^{}" '$2 == ref { print $1; exit }')"
  if [ -z "$commit" ]; then
    commit="$(printf '%s\n' "$output" | awk -v ref="refs/tags/${tag}" '$2 == ref { print $1; exit }')"
  fi
  validate_commit "$label" "$commit"
  printf '%s' "$commit"
}

resolve_release_asset_digest() {
  local repo="$1"
  local tag="$2"
  local asset_name="$3"
  local expected_prerelease="$4"
  local release_json asset_count digest
  if ! release_json="$(gh api "repos/${repo}/releases/tags/${tag}" 2>/dev/null)"; then
    fail "No GitHub Release found for ${repo}@${tag}"
  fi
  if ! printf '%s' "$release_json" | jq -e \
    --arg tag "$tag" \
    --argjson prerelease "$expected_prerelease" \
    '.draft == false and .prerelease == $prerelease and .tag_name == $tag' >/dev/null; then
    fail "Release ${repo}@${tag} is draft, has an unexpected prerelease state, or has a different tag"
  fi
  asset_count="$(printf '%s' "$release_json" \
    | jq --arg name "$asset_name" '[.assets[]? | select(.name == $name)] | length')"
  if [ "$asset_count" -ne 1 ]; then
    fail "Release ${repo}@${tag} must contain exactly one ${asset_name} asset, found ${asset_count}"
  fi
  digest="$(printf '%s' "$release_json" \
    | jq -r --arg name "$asset_name" '.assets[] | select(.name == $name) | .digest // empty' \
    | tr -d '\r')"
  case "$digest" in
    sha256:*) digest="${digest#sha256:}" ;;
  esac
  if ! printf '%s' "$digest" | grep -Eq '^[a-f0-9]{64}$'; then
    fail "Release asset ${asset_name} for ${repo}@${tag} has no valid SHA-256 digest"
  fi
  printf '%s' "$digest"
}

docker_hub_token() {
  local repo="$1"
  local token
  if ! token="$(curl -fsSL --retry 3 --proto '=https' \
    "https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repo}:pull" \
    | jq -r '.token // empty')"; then
    fail "Failed to obtain a Docker Hub token for ${repo}"
  fi
  if [ -z "$token" ]; then
    fail "Docker Hub returned an empty pull token for ${repo}"
  fi
  printf '%s' "$token"
}

docker_hub_manifest() {
  local repo="$1"
  local token="$2"
  local reference="$3"
  local manifest
  if ! manifest="$(curl -fsSL --retry 3 --proto '=https' \
    -H "Authorization: Bearer ${token}" \
    -H 'Accept: application/vnd.oci.image.index.v1+json' \
    -H 'Accept: application/vnd.docker.distribution.manifest.list.v2+json' \
    -H 'Accept: application/vnd.oci.image.manifest.v1+json' \
    -H 'Accept: application/vnd.docker.distribution.manifest.v2+json' \
    "https://registry-1.docker.io/v2/${repo}/manifests/${reference}")"; then
    fail "Failed to fetch Docker Hub manifest for ${repo}@${reference}"
  fi
  printf '%s' "$manifest"
}

docker_hub_config_revision() {
  local repo="$1"
  local token="$2"
  local manifest="$3"
  local config_digest config_json revision
  config_digest="$(printf '%s' "$manifest" | jq -r '.config.digest // empty' | tr -d '\r')"
  if ! printf '%s' "$config_digest" | grep -Eq '^sha256:[a-f0-9]{64}$'; then
    fail "Docker Hub manifest for ${repo} has an invalid config digest: ${config_digest:-<empty>}"
  fi
  if ! config_json="$(curl -fsSL --retry 3 --proto '=https' \
    -H "Authorization: Bearer ${token}" \
    "https://registry-1.docker.io/v2/${repo}/blobs/${config_digest}")"; then
    fail "Failed to fetch Docker Hub image config for ${repo}@${config_digest}"
  fi
  revision="$(printf '%s' "$config_json" \
    | jq -r '.config.Labels["org.opencontainers.image.revision"] // empty' \
    | tr -d '\r')"
  printf '%s' "$revision"
}

resolve_docker_hub_digest() {
  local repo="$1"
  local tag="$2"
  local token headers digest
  token="$(docker_hub_token "$repo")"
  headers="$WORK/${repo//\//_}-${tag}.headers"
  curl -fsS --retry 3 --proto '=https' \
    -D "$headers" \
    -o /dev/null \
    -H "Authorization: Bearer ${token}" \
    -H 'Accept: application/vnd.oci.image.index.v1+json' \
    -H 'Accept: application/vnd.docker.distribution.manifest.list.v2+json' \
    -H 'Accept: application/vnd.oci.image.manifest.v1+json' \
    -H 'Accept: application/vnd.docker.distribution.manifest.v2+json' \
    "https://registry-1.docker.io/v2/${repo}/manifests/${tag}"
  digest="$(tr -d '\r' < "$headers" \
    | awk 'tolower($1) == "docker-content-digest:" { print $2 }' \
    | tail -n 1)"
  if ! printf '%s' "$digest" | grep -Eq '^sha256:[a-f0-9]{64}$'; then
    fail "Docker Hub returned an invalid manifest digest for ${repo}:${tag}: ${digest:-<empty>}"
  fi
  printf '%s' "$digest"
}

verify_docker_hub_image_revision() {
  local repo="$1"
  local tag="$2"
  local digest="$3"
  local expected_commit="$4"
  local token manifest platforms count platform platform_digest platform_manifest revision
  token="$(docker_hub_token "$repo")"
  manifest="$(docker_hub_manifest "$repo" "$token" "$digest")"
  platforms="$(printf '%s' "$manifest" | jq -r '
    (.manifests // [])[]
    | select(.platform.os == "linux" and (.platform.architecture == "amd64" or .platform.architecture == "arm64"))
    | [.platform.architecture, .digest] | @tsv
  ' | tr -d '\r')"
  if [ -z "$platforms" ]; then
    revision="$(docker_hub_config_revision "$repo" "$token" "$manifest")"
    if [ "$revision" != "$expected_commit" ]; then
      fail "Docker image ${repo}:${tag} (${digest}) revision ${revision:-<empty>} does not match expected commit ${expected_commit}"
    fi
    return 0
  fi
  count="$(printf '%s\n' "$platforms" | wc -l | tr -d '[:space:]')"
  if [ "$count" -ne 2 ]; then
    fail "Docker image ${repo}:${tag} (${digest}) must provide linux/amd64 and linux/arm64 manifests"
  fi
  while IFS=$'\t' read -r platform platform_digest; do
    if ! printf '%s' "$platform_digest" | grep -Eq '^sha256:[a-f0-9]{64}$'; then
      fail "Docker image ${repo}:${tag} (${digest}) has invalid linux/${platform} manifest digest: ${platform_digest:-<empty>}"
    fi
    platform_manifest="$(docker_hub_manifest "$repo" "$token" "$platform_digest")"
    revision="$(docker_hub_config_revision "$repo" "$token" "$platform_manifest")"
    if [ "$revision" != "$expected_commit" ]; then
      fail "Docker image ${repo}:${tag} (${digest}) linux/${platform} revision ${revision:-<empty>} does not match expected commit ${expected_commit}"
    fi
  done <<< "$platforms"
}

download_frontend_release() {
  local release_tag="$1"
  local asset_name="$2"
  local expected_sha256="$3"
  local archive_dir="$WORK/frontend-release"
  local archive="$archive_dir/$asset_name"
  rm -rf "$archive_dir" "$FRONTEND_DIR"
  mkdir -p "$archive_dir" "$FRONTEND_DIR"
  if ! gh release download "$release_tag" --repo "$FRONTEND_REPO" \
    --pattern "$asset_name" --dir "$archive_dir" >/dev/null; then
    fail "Failed to download ${asset_name} from ${FRONTEND_REPO}@${release_tag}"
  fi
  if [ ! -f "$archive" ]; then
    fail "Downloaded frontend release asset not found: $archive"
  fi
  if ! printf '%s  %s\n' "$expected_sha256" "$archive" | sha256sum -c -; then
    fail "Frontend release asset ${asset_name} SHA-256 mismatch"
  fi
  if ! tar -xzf "$archive" -C "$FRONTEND_DIR"; then
    fail "Failed to extract frontend release asset ${asset_name}"
  fi
  printf 'Downloaded frontend release %s (%s)\n' "$release_tag" "$asset_name"
}

previous_nightly_is_current() {
  local dir="$1"
  local metadata="$dir/packages-release.json"
  local release_json="$dir/release.json"
  local previous_version
  local name
  local -a required_assets

  if ! gh api "repos/${GITHUB_REPOSITORY}/releases/tags/${PACKAGE_TAG}" > "$release_json" 2>/dev/null; then
    return 1
  fi
  if ! gh api "repos/${GITHUB_REPOSITORY}/git/ref/tags/${PACKAGE_TAG}" >/dev/null 2>&1; then
    return 1
  fi
  if ! gh release download "$PACKAGE_TAG" --repo "$GITHUB_REPOSITORY" \
    --pattern packages-release.json --dir "$dir" >/dev/null 2>&1; then
    return 1
  fi
  if ! jq -e \
    --arg tag "$PACKAGE_TAG" \
    --arg commit "$SOURCE_COMMIT" \
    --arg frontend_commit "$FRONTEND_SOURCE_COMMIT" \
    --arg backend_image "$BACKEND_IMAGE" \
    --arg frontend_image "$FRONTEND_IMAGE" \
    '.channel == "nightly" and .tag == $tag
      and .backend.sourceCommit == $commit
      and .backend.imageSourceCommit == $commit
      and .backend.image == $backend_image
      and .frontend.sourceCommit == $frontend_commit
      and .frontend.imageSourceCommit == $frontend_commit
      and .frontend.image == $frontend_image
      and (.packageVersion | type) == "string"
      and (.packageVersion | test("^[0-9]+\\.[0-9]+\\.[0-9]+-[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]{8}$"))' \
    "$metadata" >/dev/null 2>&1; then
    return 1
  fi
  if ! jq -e \
    --arg tag "$PACKAGE_TAG" \
    '.tag_name == $tag and .draft == false and .prerelease == true' \
    "$release_json" >/dev/null 2>&1; then
    return 1
  fi

  previous_version="$(jq -r '.packageVersion' "$metadata" | tr -d '\r')"
  required_assets=(
    "SHA256SUMS"
    "packages-release.json"
    "rustdesk-console_${previous_version}_amd64.deb"
    "rustdesk-console_${previous_version}_arm64.deb"
    "rustdesk-console-x86_64-${previous_version}-0001.spk"
    "rustdesk-console-armv8-${previous_version}-0001.spk"
    "rustdesk-console-fnos-native-x86-${previous_version}.fpk"
    "rustdesk-console-fnos-native-arm-${previous_version}.fpk"
    "rustdesk-console-fnos-docker-${previous_version}.fpk"
  )
  for name in "${required_assets[@]}"; do
    if ! jq -e --arg name "$name" \
      'any(.assets[]?; .name == $name and ((.size // 0) > 0))' \
      "$release_json" >/dev/null 2>&1; then
      return 1
    fi
  done
  return 0
}

if [ "$CHANNEL" = stable ]; then
  BACKEND_VERSION="${BACKEND_VERSION_INPUT:-}"
  FRONTEND_VERSION="${FRONTEND_VERSION_INPUT:-}"
  validate_stable_version "backend_version input" "$BACKEND_VERSION"
  validate_stable_version "frontend_version input" "$FRONTEND_VERSION"

  validate_official_release "$BACKEND_REPO" "$BACKEND_VERSION"
  if ! SOURCE_COMMIT="$(git -C "$REPO_ROOT" rev-parse --verify --quiet "refs/tags/${BACKEND_VERSION}^{commit}")"; then
    fail "Backend tag ${BACKEND_VERSION} is not available in the checkout; fetch tags first"
  fi
  validate_commit "Backend release commit" "$SOURCE_COMMIT"
  backend_package_version="$(git -C "$REPO_ROOT" show "${SOURCE_COMMIT}:package.json" 2>/dev/null \
    | jq -r '.version // empty' | tr -d '\r')"
  if [ "$backend_package_version" != "$BACKEND_VERSION" ]; then
    fail "Backend tag ${BACKEND_VERSION} has package.json version ${backend_package_version:-missing}"
  fi

  FRONTEND_EXPECTED_COMMIT="$(resolve_remote_tag_commit "$FRONTEND_REPO" "$FRONTEND_VERSION" "Frontend release tag ${FRONTEND_VERSION} commit")"
  FRONTEND_RELEASE_TAG="$FRONTEND_VERSION"
  FRONTEND_ASSET_NAME="rustdesk-console-web-${FRONTEND_VERSION}.tar.gz"
  FRONTEND_ASSET_SHA256="$(resolve_release_asset_digest "$FRONTEND_REPO" "$FRONTEND_RELEASE_TAG" "$FRONTEND_ASSET_NAME" false)"

  expected_tag="packages-${BACKEND_VERSION}-${FRONTEND_VERSION}"
  refs_json="$(gh api "repos/${GITHUB_REPOSITORY}/git/matching-refs/tags/${expected_tag}")"
  if printf '%s' "$refs_json" \
    | jq -e --arg ref "refs/tags/${expected_tag}" 'any(.[]; .ref == $ref)' >/dev/null; then
    fail "Tag ${expected_tag} already exists"
  fi
  if gh api "repos/${GITHUB_REPOSITORY}/releases/tags/${expected_tag}" >/dev/null 2>&1; then
    fail "Release ${expected_tag} already exists"
  fi

  backend_image_tag="$BACKEND_VERSION"
  frontend_image_tag="$FRONTEND_VERSION"
else
  SOURCE_COMMIT="$(resolve_remote_tag_commit "$BACKEND_REPO" nightly "Backend nightly tag commit")"
  if ! git -C "$REPO_ROOT" cat-file -e "${SOURCE_COMMIT}^{commit}" 2>/dev/null; then
    fail "Backend nightly tag commit ${SOURCE_COMMIT} is not available in the checkout; fetch tags first"
  fi
  BACKEND_VERSION="$(git -C "$REPO_ROOT" show "${SOURCE_COMMIT}:package.json" 2>/dev/null \
    | jq -r '.version // empty' | tr -d '\r')"
  validate_stable_version "Backend package.json version on nightly tag" "$BACKEND_VERSION"

  FRONTEND_EXPECTED_COMMIT="$(resolve_remote_tag_commit "$FRONTEND_REPO" nightly "Frontend nightly tag commit")"
  FRONTEND_RELEASE_TAG="nightly"
  FRONTEND_ASSET_NAME="rustdesk-console-web-nightly.tar.gz"
  FRONTEND_ASSET_SHA256="$(resolve_release_asset_digest "$FRONTEND_REPO" "$FRONTEND_RELEASE_TAG" "$FRONTEND_ASSET_NAME" true)"
  backend_image_tag="nightly"
  frontend_image_tag="nightly"
fi

backend_digest="$(resolve_docker_hub_digest "$BACKEND_REPO" "$backend_image_tag")"
frontend_digest="$(resolve_docker_hub_digest "$FRONTEND_REPO" "$frontend_image_tag")"
BACKEND_IMAGE="${BACKEND_REPO}:${backend_image_tag}@${backend_digest}"
FRONTEND_IMAGE="${FRONTEND_REPO}:${frontend_image_tag}@${frontend_digest}"

download_frontend_release "$FRONTEND_RELEASE_TAG" "$FRONTEND_ASSET_NAME" "$FRONTEND_ASSET_SHA256"
metadata_version="$(jq -r '.version // empty' "$FRONTEND_DIR/release-metadata.json" | tr -d '\r')"
metadata_commit="$(jq -r '.sourceCommit // empty' "$FRONTEND_DIR/release-metadata.json" | tr -d '\r')"
validate_stable_version "Frontend release metadata version" "$metadata_version"
validate_commit "Frontend release metadata sourceCommit" "$metadata_commit"
if [ "$metadata_commit" != "$FRONTEND_EXPECTED_COMMIT" ]; then
  fail "Frontend release sourceCommit ${metadata_commit} does not match tag ${FRONTEND_RELEASE_TAG} commit ${FRONTEND_EXPECTED_COMMIT}"
fi
if [ "$CHANNEL" = stable ] && [ "$metadata_version" != "$FRONTEND_VERSION" ]; then
  fail "Frontend release metadata version ${metadata_version} does not match requested ${FRONTEND_VERSION}"
fi
if [ "$CHANNEL" = nightly ]; then
  FRONTEND_VERSION="$metadata_version"
fi
FRONTEND_SOURCE_COMMIT="$metadata_commit"

verify_docker_hub_image_revision "$BACKEND_REPO" "$backend_image_tag" "$backend_digest" "$SOURCE_COMMIT"
verify_docker_hub_image_revision "$FRONTEND_REPO" "$frontend_image_tag" "$frontend_digest" "$FRONTEND_SOURCE_COMMIT"

if [ "$CHANNEL" = nightly ]; then
  NIGHTLY_DATE="${NIGHTLY_DATE:-$(date -u +%Y%m%d)}"
else
  NIGHTLY_DATE=""
fi

export PACKAGE_CHANNEL="$CHANNEL"
export BACKEND_VERSION FRONTEND_VERSION BACKEND_IMAGE FRONTEND_IMAGE
export SOURCE_COMMIT FRONTEND_SOURCE_COMMIT NIGHTLY_DATE
unset PACKAGE_VERSION PACKAGE_TAG BACKEND_RUNTIME_VERSION

# shellcheck source=packaging/scripts/common.sh
. "$SCRIPT_DIR/common.sh"
validate_frontend_dir "$FRONTEND_DIR"

SHOULD_BUILD="true"
if [ "$CHANNEL" = nightly ] && [ "$FORCE_NIGHTLY" != "true" ]; then
  previous_dir="$WORK/previous"
  mkdir -p "$previous_dir"
  if previous_nightly_is_current "$previous_dir"; then
    SHOULD_BUILD="false"
  fi
fi

if [ "$CHANNEL" = nightly ]; then
  RELEASE_NAME="Nightly packages ${PACKAGE_VERSION}"
  RELEASE_MODE="Nightly standalone Console packages. This prerelease is updated in place on the \`${PACKAGE_TAG}\` tag."
else
  RELEASE_NAME="Packages ${PACKAGE_VERSION}"
  RELEASE_MODE="Stable standalone Console packages. This immutable release is published under the \`${PACKAGE_TAG}\` tag."
fi

GENERATED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
WORKFLOW_COMMIT="${GITHUB_SHA:-$(git -C "$REPO_ROOT" rev-parse HEAD)}"
validate_commit "Workflow commit" "$WORKFLOW_COMMIT"
WORKFLOW_RUN_ID="${GITHUB_RUN_ID:-}"
WORKFLOW_RUN_URL=""
if [ -n "$WORKFLOW_RUN_ID" ]; then
  WORKFLOW_RUN_URL="https://github.com/${GITHUB_REPOSITORY}/actions/runs/${WORKFLOW_RUN_ID}"
fi

jq -n \
  --arg channel "$PACKAGE_CHANNEL" \
  --arg packageVersion "$PACKAGE_VERSION" \
  --arg tag "$PACKAGE_TAG" \
  --arg generatedAt "$GENERATED_AT" \
  --arg repository "$GITHUB_REPOSITORY" \
  --arg workflowCommit "$WORKFLOW_COMMIT" \
  --arg workflowRunId "$WORKFLOW_RUN_ID" \
  --arg workflowRunUrl "$WORKFLOW_RUN_URL" \
  --arg backendVersion "$BACKEND_VERSION" \
  --arg backendRuntimeVersion "$BACKEND_RUNTIME_VERSION" \
  --arg backendSourceCommit "$SOURCE_COMMIT" \
  --arg backendImage "$BACKEND_IMAGE" \
  --arg backendImageSourceCommit "$SOURCE_COMMIT" \
  --arg frontendVersion "$FRONTEND_VERSION" \
  --arg frontendSourceCommit "$FRONTEND_SOURCE_COMMIT" \
  --arg frontendImage "$FRONTEND_IMAGE" \
  --arg frontendImageSourceCommit "$FRONTEND_SOURCE_COMMIT" \
  '{
    schemaVersion: 1,
    channel: $channel,
    packageVersion: $packageVersion,
    tag: $tag,
    generatedAt: $generatedAt,
    workflow: {
      repository: $repository,
      commit: $workflowCommit,
      runId: $workflowRunId,
      runUrl: $workflowRunUrl
    },
    backend: {
      version: $backendVersion,
      runtimeVersion: $backendRuntimeVersion,
      sourceCommit: $backendSourceCommit,
      image: $backendImage,
      imageSourceCommit: $backendImageSourceCommit
    },
    frontend: {
      version: $frontendVersion,
      sourceCommit: $frontendSourceCommit,
      image: $frontendImage,
      imageSourceCommit: $frontendImageSourceCommit
    }
  }' > "$META_DIR/packages-release.json"

{
  printf '%s\n\n' "$RELEASE_MODE"
  printf '%s\n\n' "Standalone package releases are independent of Console application releases and are ignored by the Console updater catalog."
  printf '## Components\n\n'
  printf -- '- **Package version:** `%s`\n' "$PACKAGE_VERSION"
  printf -- '- **Channel:** `%s`\n' "$CHANNEL"
  printf -- '- **Generated at:** `%s`\n' "$GENERATED_AT"
  printf -- '- **Backend:** `%s` (runtime `%s`), commit [`%s`](https://github.com/%s/commit/%s)\n' \
    "$BACKEND_VERSION" "$BACKEND_RUNTIME_VERSION" "$SOURCE_COMMIT" "$BACKEND_REPO" "$SOURCE_COMMIT"
  printf -- '  - Image: `%s` (source commit verified)\n' "$BACKEND_IMAGE"
  printf -- '- **Frontend:** `%s`, commit [`%s`](https://github.com/%s/commit/%s)\n' \
    "$FRONTEND_VERSION" "$FRONTEND_SOURCE_COMMIT" "$FRONTEND_REPO" "$FRONTEND_SOURCE_COMMIT"
  printf -- '  - Release asset: `%s` (SHA-256 verified)\n' "$FRONTEND_ASSET_NAME"
  printf -- '  - Image: `%s` (source commit verified)\n\n' "$FRONTEND_IMAGE"
  printf '## Verification\n\n'
  printf 'Download all assets and verify them with `sha256sum -c SHA256SUMS`.\n\n'
  if [ -n "$WORKFLOW_RUN_URL" ]; then
    printf 'Packaging workflow: [run](%s) at commit `%s`.\n' "$WORKFLOW_RUN_URL" "$WORKFLOW_COMMIT"
  else
    printf 'Packaging workflow commit: `%s`.\n' "$WORKFLOW_COMMIT"
  fi
} > "$META_DIR/packages-release-notes.md"

{
  printf 'should_build=%s\n' "$SHOULD_BUILD"
  printf 'channel=%s\n' "$CHANNEL"
  printf 'package_version=%s\n' "$PACKAGE_VERSION"
  printf 'package_tag=%s\n' "$PACKAGE_TAG"
  printf 'release_name=%s\n' "$RELEASE_NAME"
  printf 'nightly_date=%s\n' "$NIGHTLY_DATE"
  printf 'backend_version=%s\n' "$BACKEND_VERSION"
  printf 'frontend_version=%s\n' "$FRONTEND_VERSION"
  printf 'backend_source_commit=%s\n' "$SOURCE_COMMIT"
  printf 'frontend_source_commit=%s\n' "$FRONTEND_SOURCE_COMMIT"
  printf 'backend_image=%s\n' "$BACKEND_IMAGE"
  printf 'frontend_image=%s\n' "$FRONTEND_IMAGE"
} >> "$GITHUB_OUTPUT"

printf 'Prepared %s package release %s (tag %s), should_build=%s\n' \
  "$CHANNEL" "$PACKAGE_VERSION" "$PACKAGE_TAG" "$SHOULD_BUILD"

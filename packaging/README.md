# Standalone Console packages

This directory builds Console-only packages for fnOS, Debian-derived systems,
and Synology DSM 7. They contain the RustDesk Console backend and the official
web frontend. They do **not** include `hbbs` or `hbbr`.

## Packages

| Target | Architectures | Package |
| --- | --- | --- |
| fnOS Native | `x86`, `arm` | `rustdesk-console-fnos-native-<arch>-<version>.fpk` |
| fnOS Docker | `all` (x86_64 and aarch64 images) | `rustdesk-console-fnos-docker-<version>.fpk` |
| Debian / iNextOS / Armbian | `amd64`, `arm64` | `rustdesk-console_<version>_<arch>.deb` |
| Synology DSM 7.2+ | `x86_64`, `armv8` | `rustdesk-console-<arch>-<version>-0001.spk` |

`<version>` is the derived standalone package version
(`<backend-version>-<frontend-version>` for stable releases and
`<backend-version>-<frontend-version>.<YYYYMMDD>` for Nightly builds), not an
application version by itself.

All packages expose the Console on HTTP port `21114`. Open
`http://<host>:21114/setup` on a fresh installation to create the first
administrator account. After setup, use `http://<host>:21114/`.

The frontend is never built from source here. The packaging workflow downloads
the official frontend GitHub Release archive (`rustdesk-console-web-1.10.0.tar.gz`
for stable or `rustdesk-console-web-nightly.tar.gz` for Nightly), verifies its
GitHub asset SHA-256 digest, and requires `release-metadata.json` to match the
expected frontend version and source commit. For fnOS Docker, the workflow also
resolves the official backend and frontend image tags to immutable manifest
digests and verifies their OCI revisions match the expected component commits.
Local builds must supply explicit digest-pinned image references and extract
the frontend with `extract-frontend.sh`; the frontend image ships the same
`dist/` assets as the Release archive.

The fnOS Docker package pulls the digest-pinned official frontend image and
the digest-pinned official backend image when the application starts. The
workflow injects the resolved references into the Compose template for each
release. No local backend or frontend image build is performed for that
package, and no `hbbs`/`hbbr` services are included.

## Versioning

Standalone package versions are derived automatically from the backend and
frontend versions; there is no separate version file to bump.

- Stable: `PACKAGE_VERSION` is `<backend-version>-<frontend-version>` (for
  example `1.15.0-1.10.0`) using the `backend_version` and `frontend_version`
  workflow inputs. The workflow verifies that both official stable GitHub
  Releases and their tags exist, builds the backend source from the backend
  release tag commit, validates the frontend Release archive against its tag
  commit, and verifies both Docker image revisions match those commits.
- Nightly: `PACKAGE_VERSION` is
  `<backend-base-version>-<frontend-base-version>.<YYYYMMDD>` (for example
  `1.15.0-1.10.0.20261227`). The backend base version comes from `package.json`
  at the backend `nightly` tag commit, and native backend packages are built
  from that commit with runtime version
  `<backend-base-version>-nightly.<YYYYMMDD>`. The frontend base version comes
  from the frontend `nightly` Release archive's `release-metadata.json`. The
  fnOS Docker package pins the `nightly` backend and frontend images at the
  digests resolved when preparation starts, after verifying both image
  revisions match their repositories' `nightly` tag commits.

Package filenames, tags, Debian `Version`, and Synology `INFO` use
`PACKAGE_VERSION`. Runtime backend metadata (`package.json`, `build-info.json`,
and `release-metadata.json`) uses the runtime backend version: the selected
backend version for stable packages and
`<backend-base-version>-nightly.<YYYYMMDD>` for Nightly.

fnOS `manifest` files use a separate `FNOS_VERSION` because `fnpack` only
accepts `x.y.z` or `x.y.z-r` with at most six digits per component:

- Stable: `<backend-version>-<frontend-revision>`, where a frontend version
  `a.b.c` is encoded as `a * 10000 + b * 100 + c` (each component `0`-`99`),
  for example `1.15.0-11000` for backend `1.15.0` and frontend `1.10.0`.
- Nightly: `<backend-version>-<YYMMDD>`, for example `1.15.0-261227` for
  Nightly date `2026-12-27`.

Every `PACKAGE_VERSION` segment is numeric, separated by `.`, `-`, or `_`, and
within Synology's `0`-`2147483647` limit, so the derived package version is
valid for Debian and Synology; `FNOS_VERSION` is validated separately for
fnOS.

Package tags use the `packages-` namespace so they are not treated as stable
Console application releases by the updater catalog:

- Stable releases use immutable tags
  `packages-<backend-version>-<frontend-version>` (for example
  `packages-1.15.0-1.10.0`).
- Nightly releases use a moving `packages-nightly` tag and a prerelease that
  is replaced in place only after a successful build.

Package releases are independent of the backend and frontend release tag
series and never include an `update-manifest.json`.

## CI workflow

`.github/workflows/packages.yml` has no `push` trigger. It runs on:

- `workflow_dispatch` with `channel: stable` (requires `backend_version` and
  `frontend_version`) or `channel: nightly` (optional `force`), and
- a daily schedule at 18:00 UTC (02:00 CST), after the official backend and
  frontend Nightly workflows, using the Nightly channel.

The workflow must run from `refs/heads/main`. Its `prepare` job validates the
inputs, resolves and verifies Docker Hub image digests and OCI revisions,
verifies official Releases/tags for stable requests, downloads and validates
the frontend Release archive, derives `PACKAGE_VERSION` and the tag, and
checks for existing stable tags/releases. For Nightly it resolves the backend
and frontend `nightly` tag commits, validates the frontend Release archive
against the frontend tag commit, compares the previous `packages-nightly`
release metadata, verifies its tag and assets are complete, and skips the build
jobs when the backend commit and backend/frontend image digests are unchanged,
unless `force` is enabled. All build jobs receive the prepared versions,
commits, and pinned images; native backend builds export source from the
selected backend commit instead of the packaging checkout's working tree.

The `bundle` job verifies all seven per-package checksums, requires the exact
seven package filenames for `PACKAGE_VERSION`, and creates `SHA256SUMS`. Only
after every build and bundle step succeeds does `publish` create the tag and
GitHub Release. Stable publishing fails if its tag or Release already exists;
if stable publication fails after creating its tag, the publish job removes the
unpublished tag/Release so the same version can be retried. Nightly replaces
`packages-nightly` and its prerelease only after verification.
The release uploads the seven packages, `SHA256SUMS`, and
`packages-release.json` metadata (component versions, source commits, image
digests and verified image source commits, and workflow run). `make_latest`
is disabled so package releases do not replace application releases as
GitHub's latest.

All matrices use separate x86_64 and arm64 runners where the package contains
architecture-specific native modules or executables.

The workflow pins the Node build images and fnpack 1.3.4 with verified SHA-256
hashes in `packaging/scripts/common.sh`. Official backend/frontend image tags
are resolved by the workflow at preparation time and passed to the build jobs
as digest-pinned references; the Compose template uses placeholders that are
replaced during fnOS Docker packaging.

fnpack produces unsigned packages with `fnpack build --nosign`. The resulting
`.fpk` files are suitable for local/manual installation and testing only. They
must not be submitted to the fnOS app store without being signed with a valid
fnOS developer certificate.

## Required build tools

The build scripts are intended for Linux CI runners with:

- `bash`, `curl`, `git`, `tar`, `gzip`, `sha256sum`, `python3`
- Docker
- `dpkg-deb` and `readelf` (or `objdump`) for Debian packages
- a build host matching the target architecture for arm packages

The workflow's `prepare` and `publish` jobs also use `gh` and `jq`.

The Packaged Node runtimes are built in `node:24-bookworm` for Debian and
fnOS Native (SEA), and in `node:26-bookworm` for Synology (normal Node
deployment plus production dependencies). Debian packages are rejected if any
ELF file requires a glibc symbol newer than 2.36.

### Manual build commands

Package builds read their context from environment variables.
`PACKAGE_VERSION`, `PACKAGE_TAG`, `BACKEND_RUNTIME_VERSION`, and `FNOS_VERSION`
are derived from `PACKAGE_CHANNEL`, the component versions, and (for Nightly)
`NIGHTLY_DATE`. `SOURCE_COMMIT` selects the backend commit to build; packaging
scripts and templates still come from the current checkout. The build scripts
export that commit with `git archive`, so the commit and tags must be present
locally (for example after `git fetch --tags`).

Stable example:

```bash
export PACKAGE_CHANNEL=stable
export BACKEND_VERSION=1.15.0
export FRONTEND_VERSION=1.10.0
export BACKEND_IMAGE="databk/rustdesk-console:${BACKEND_VERSION}@sha256:<digest>"
export FRONTEND_IMAGE="databk/rustdesk-console-web:${FRONTEND_VERSION}@sha256:<digest>"
export SOURCE_COMMIT="$(git rev-parse "${BACKEND_VERSION}^{commit}")"
```

Nightly example:

```bash
export PACKAGE_CHANNEL=nightly
export NIGHTLY_DATE="$(date -u +%Y%m%d)"
export BACKEND_VERSION=1.15.0   # package.json version at the selected nightly commit
export FRONTEND_VERSION=1.10.0  # frontend release-metadata.json version
export BACKEND_IMAGE="databk/rustdesk-console:nightly@sha256:<digest>"
export FRONTEND_IMAGE="databk/rustdesk-console-web:nightly@sha256:<digest>"
export SOURCE_COMMIT="$(git rev-parse nightly^{commit})"
```

Then run:

```bash
# Extract the official frontend once from its digest-pinned image.
bash packaging/scripts/extract-frontend.sh dist/frontend

# Debian
bash packaging/debian/build.sh amd64 dist/out dist/frontend
bash packaging/debian/build.sh arm64 dist/out dist/frontend

# Synology
bash packaging/synology/build.sh x86_64 dist/out dist/frontend
bash packaging/synology/build.sh armv8 dist/out dist/frontend

# fnOS Native
bash packaging/fnos/build-native.sh x86 dist/out dist/frontend
bash packaging/fnos/build-native.sh arm dist/out dist/frontend

# fnOS Docker (does not need the extracted frontend)
bash packaging/fnos/build-docker.sh dist/out
```

## Debian package

- Package name: `rustdesk-console`
- Architectures: `amd64`, `arm64` (glibc 2.36 baseline)
- Runtime: `/usr/lib/rustdesk-console/backend/rustdesk-console` (SEA)
- Frontend: `/usr/lib/rustdesk-console/public/`
- Service: `rustdesk-console.service`
- Configuration: `/etc/rustdesk-console/backend.env` (Debian conffile)
- Data: `/var/lib/rustdesk-console`
- Service user/group: `rustdesk-console`

The package depends on `libc6 (>= 2.36)`, `libstdc++6`, `libatomic1`, and
`ca-certificates`. The post-install script creates the service user and data
directory and generates a random `JWT_SECRET` in `backend.env` when absent or
empty. The systemd unit runs `rustdesk-console migrate` as `ExecStartPre`
before the backend starts. Configuration edits are preserved across upgrades.

```bash
sudo apt install ./rustdesk-console_1.15.0-1.10.0_amd64.deb
sudo systemctl status rustdesk-console
sudo systemctl restart rustdesk-console
```

A normal remove preserves data and configuration. `apt purge` removes
`/var/lib/rustdesk-console`, `/etc/rustdesk-console`, and the service account.

## Synology DSM 7 package

- Package: `rustdesk-console`
- Architectures: `x86_64`, `armv8`
- DSM minimum: `7.2-60085`
- Dependency: `Node.js_v26` (`pkg_min_ver=26.13.1-2010`)
- Runtime: `/var/packages/Node.js_v26/target/usr/local/bin/node`
  with the Console application in the package target under `share/rustdesk-console`
- Configuration: `${SYNOPKG_PKGVAR}/backend.env`
- Data: `${SYNOPKG_PKGVAR}` (typically `/var/packages/rustdesk-console/var`)
- Logs/PID: `${SYNOPKG_PKGVAR}/rustdesk-console.log` and
  `${SYNOPKG_PKGVAR}/rustdesk-console.pid`

Native production dependencies are installed in the `node:26-bookworm` build
container, and `sqlite3` is rebuilt from source there so the packaged addon does
not depend on prebuilt binaries targeting a newer glibc.

Install the SPK from Package Center. The `Node.js_v26` package must be
installed and enabled. Package scripts run as the unprivileged package user
via `conf/privilege`; post-install/post-upgrade copy the default environment
file if needed and generate a random `JWT_SECRET`. The start script loads the
environment literally, runs `migrate`, and then starts the Node backend. It
manages the PID file and stops with TERM before escalating to KILL. Status
checks use the DSM exit-code contract (`0` running, `1` stale/dead PID,
`3` not running, `4` unknown, `150` broken package).

The DSM UI shortcut and firewall port configuration are registered through
`app/config` and `app/rustdesk-console.sc` on port `21114`.

## fnOS Native package

- Platform: `x86` or `arm`
- Runtime: SEA executable in `${TRIM_APPDEST}/backend/`
- Frontend: static files in `${TRIM_APPDEST}/public/`
- Configuration: `${TRIM_PKGETC}/backend.env`
- Data: `${TRIM_PKGVAR}`
- Logs/PID: `${TRIM_PKGVAR}/rustdesk-console.log` and
  `${TRIM_PKGVAR}/rustdesk-console.pid`

The package runs as the isolated `rustdesk-console` package user. The
environment uses `PUBLIC_DIR=${TRIM_APPDEST}/public`,
`DATA_DIR=${TRIM_PKGVAR}`, `DB_TYPE=sqlite`, `HOST=0.0.0.0`, and
`PORT=${TRIM_SERVICE_PORT}`. Install/upgrade initialization and `cmd/main`
create a private configuration file and generate a random `JWT_SECRET` when
absent. Startup runs `migrate` before launching the SEA binary; `cmd/main`
implements `start`, `stop`, and `status` using a PID file and TERM-then-KILL
shutdown. The package has no Node.js or curl/wget runtime dependency.

## fnOS Docker package

- Platform: `all`
- Compose project: `rustdesk-console`, declared through
  `config/resource` at `app/docker/docker-compose.yaml`
- Containers: `rustdesk-console-fnos` and `rustdesk-console-web-fnos`
- Images: official backend and frontend images pinned by digest in
  `app/docker/docker-compose.yaml` for the release, pulled at runtime; no local
  image build and no bundled `hbbs`/`hbbr`
- Port: `${TRIM_SERVICE_PORT}:80` on the web container; backend listens on
  `3000` internally
- Configuration: `${TRIM_PKGETC}/backend.env` (generated with a random
  `JWT_SECRET`, mode `0600`, and used as Compose `env_file`)
- Data: `${TRIM_PKGVAR}:/data`
- Reverse proxy: web container reaches the backend at `http://backend:3000`

The Compose project is managed by fnOS. `cmd/main` returns immediately for
`start`/`stop` and reports `status` only when both containers are running. The
backend uses `TRUSTED_PROXY=true`, SQLite in `/data`, and runs migrations on
start.

## Static frontend hosting and configuration

The backend only serves the SPA when `PUBLIC_DIR` is explicitly set. `/api`
requests (including encoded, backslash, dot-segment and mixed-case variants)
always pass through to the existing NestJS handlers and are never served from
static files or the SPA fallback.
The WebSocket endpoint `/api/web-client/socket` therefore continues to use the
existing backend gateway; no additional proxy is needed for same-origin
packages.

Existing static files are served with the same cache policy as the official
frontend nginx configuration:

- `no-store`: `index.html`, `sw.js`, `system-update-health.json`,
  `web-client-worker.json`, and SPA fallback responses
- `public, max-age=31536000, immutable`: `js`, `wasm`, `css`, `png`, `jpg`,
  `jpeg`, `gif`, `ico`, `svg`, `woff`, `woff2`, `ttf`, `eot`
- `no-cache`: other static files

Missing files under `/assets` and missing files with extensions return 404.
Only extensionless `GET`/`HEAD` page routes outside `/api` and `/assets` fall
back to `index.html`.

Environment files and credentials are package-local and mode-restricted:

- Debian: `/etc/rustdesk-console/backend.env`
- Synology: `${SYNOPKG_PKGVAR}/backend.env`
- fnOS Native: `${TRIM_PKGETC}/backend.env`
- fnOS Docker: `${TRIM_PKGETC}/backend.env`

A random 64-hex-character `JWT_SECRET` is generated when it is missing or its
effective value is empty (for example, quoted-empty in an environment file).
Keep these files private; changing the secret invalidates existing sessions.
On upgrades, existing configuration files are preserved and missing keys are
filled in without overwriting user values.

## Verification and checksums

Every package build job uploads its package together with a per-file `.sha256`
checksum. The bundle job verifies those checksums, removes the per-file
checksum files, requires the exact seven expected package filenames for
`PACKAGE_VERSION`, and creates a single `SHA256SUMS` file. The `packages-bundle`
artifact contains the seven packages and `SHA256SUMS`; publishing also uploads
`packages-release.json` and uses generated release notes containing component
commits, verified image source commits, and image digests.

```bash
sha256sum -c SHA256SUMS
```

Unsigned fnOS `.fpk` files produced by this workflow are never a substitute for
a signed store submission.

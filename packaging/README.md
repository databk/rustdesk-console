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

`<version>` is the standalone package version from `packaging/VERSION`, not
the backend or frontend application version.

All packages expose the Console on HTTP port `21114`. Open
`http://<host>:21114/setup` on a fresh installation to create the first
administrator account. After setup, use `http://<host>:21114/`.

The frontend is never built from source here. It is extracted from the pinned
official image:

```text
databk/rustdesk-console-web:1.10.0@sha256:3fa15724984f3dd6dae44cdb4f2a2c7b0e05baf23d06c2b8113d75057488352b
```

The fnOS Docker package pulls this frontend image and the pinned official
backend image when the application starts:

```text
databk/rustdesk-console:1.15.0@sha256:1470c0b11bb90a373c5e275296911d2054ea73f6ff3d69d922ceeca158af28e2
```

No local backend or frontend image build is performed for that package, and
no `hbbs`/`hbbr` services are included.

## Versioning

Standalone packages use an independent stable semantic version stored in
`packaging/VERSION` (currently `1.0.0`), with no prefix. Package filenames and
package metadata (Debian `Version`, Synology `INFO`, fnOS `manifest`) use this
package version. The runtime still reports the pinned backend version
(`BACKEND_VERSION`, currently `1.15.0`); the frontend version is pinned
separately (`FRONTEND_VERSION`, currently `1.10.0`). When either component
changes, update its version and image digest in `packaging/scripts/common.sh`
and the Compose template if needed, then increment `packaging/VERSION` for the
new package release.

Package releases use Git tags of the form `packages-<package-version>` (for
example `packages-1.0.0`), also without a `v` prefix. The `packages-` namespace
is required so the tag is not treated as a stable Console application release
by the updater catalog. Package releases are independent of the backend and
frontend release tag series and do not require an `update-manifest.json`.

## CI workflow

`.github/workflows/packages.yml` is triggered manually or by `packages-*` tag
pushes.

- By default it builds and uploads artifacts plus SHA-256 checksums only.
- Publishing to a GitHub Release requires `workflow_dispatch` with
  `publish` enabled **and** running the workflow from a tag matching
  `packages-<package-version>` from `packaging/VERSION` (no `v` prefix).
- The publish job only runs when every selected package job and the bundle job
  succeed. It verifies the consolidated `SHA256SUMS` before uploading files.
- All matrices use separate x86_64 and arm64 runners where the package contains
  architecture-specific native modules or executables.

The workflow pins the official backend/frontend image digests, the Node build
images, and fnpack 1.3.4 with verified SHA-256 hashes. `packaging/scripts/common.sh`
is the single source of truth for these pins. Keep the Compose template image
references in sync with that file.

fnpack produces unsigned packages with `fnpack build --nosign`. The resulting
`.fpk` files are suitable for local/manual installation and testing only. They
must not be submitted to the fnOS app store without being signed with a valid
fnOS developer certificate.

## Required build tools

The build scripts are intended for Linux CI runners with:

- `bash`, `curl`, `tar`, `gzip`, `sha256sum`, `python3`
- Docker
- `dpkg-deb` and `readelf` (or `objdump`) for Debian packages
- a build host matching the target architecture for arm packages

The Packaged Node runtimes are built in `node:24-bookworm` for Debian and
fnOS Native (SEA), and in `node:26-bookworm` for Synology (normal Node
deployment plus production dependencies). Debian packages are rejected if any
ELF file requires a glibc symbol newer than 2.36.

### Manual build commands

Set `SOURCE_COMMIT` if you are building from a tree where `git rev-parse HEAD`
is not the intended source revision.

```bash
export SOURCE_COMMIT="$(git rev-parse HEAD)"

# Extract the official frontend once.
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
sudo apt install ./rustdesk-console_1.0.0_amd64.deb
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
- Images: pinned official backend and frontend images listed above, pulled at
  runtime; no local image build and no bundled `hbbs`/`hbbr`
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

Every pushed package job uploads its package together with a per-file
`.sha256` checksum. The bundle job verifies those checksums, removes the
per-file checksum files, requires all seven packages, and creates a single
`SHA256SUMS` file. The `packages-bundle` artifact contains the seven packages
and `SHA256SUMS`.

```bash
sha256sum -c SHA256SUMS
```

Unsigned fnOS `.fpk` files produced by this workflow are never a substitute for
a signed store submission.

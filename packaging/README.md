# Standalone System Packages (Debian / Synology / fnOS)

**English** · [简体中文](README.zh-CN.md)

[Home](../README.md) · [Operations Guide](../docs/guide.md)

This directory builds standalone system packages for **fnOS**, **Debian-based Linux**, and **Synology DSM 7**. Each package includes the RustDesk Console backend and the official web frontend. They do **not** include `hbbs` or `hbbr`.

> [!TIP]
> All packages listen on HTTP port `21114`. After a fresh install, open `http://<host>:21114/setup` to create the first administrator account, then sign in at `http://<host>:21114/`.

---

## Packages

| Target | Architectures | Package Filename |
| :--- | :--- | :--- |
| **fnOS Native** | `x86`, `arm` | `rustdesk-console-fnos-native-<arch>-<version>.fpk` |
| **fnOS Docker** | `all` (`x86_64` and `aarch64` images) | `rustdesk-console-fnos-docker-<version>.fpk` |
| **Debian / iNextOS / Armbian** | `amd64`, `arm64` | `rustdesk-console_<version>_<arch>.deb` |
| **Synology DSM 7.2+** | `x86_64`, `armv8` | `rustdesk-console-<arch>-<version>-0001.spk` |

- **Combined version (`<version>`)**: `<version>` combines the backend and frontend versions (`<backend-version>-<frontend-version>` for stable releases, or `<backend-version>-<frontend-version>.<YYYYMMDD>` for Nightly), rather than referring to a single component.
- **Official frontend files**: The frontend is never rebuilt from source here. CI downloads the official frontend GitHub Release archive (`rustdesk-console-web-1.10.0.tar.gz` for stable or `rustdesk-console-web-nightly.tar.gz` for Nightly), verifies its GitHub asset SHA-256 digest, and checks that `release-metadata.json` matches the expected frontend version and source commit.
- **Pinned fnOS Docker images**: For fnOS Docker, CI resolves the official backend and frontend image tags to pinned image digests (SHA-256), verifies that their OCI revisions match the expected component commits, and writes those pinned references into the Compose template. No images are built locally, and no `hbbs`/`hbbr` services are bundled.
- **Local builds**: Local builds require explicit digest-pinned image references and extract the frontend with `extract-frontend.sh` (the frontend image ships the same `dist/` files as the Release archive).

### Download and Verify (All Platforms)

1. Open [GitHub Releases](https://github.com/databk/rustdesk-console/releases) and find the package release tag you want:
   - **Stable**: `packages-<backend>-<frontend>` (for example, `packages-1.15.0-1.10.0`)
   - **Nightly**: `packages-nightly`
2. Download the package matching your platform and CPU architecture together with `SHA256SUMS` from the same release into the same directory.
3. Verify the file integrity before installing:

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

Confirm that the output prints `<your-package-filename>: OK`.

---

## Platform Guides

### Debian / iNextOS / Armbian (`.deb`)

| Item | Value |
| :--- | :--- |
| **Package name** | `rustdesk-console` |
| **Architectures** | `amd64`, `arm64` (`glibc 2.36+`) |
| **Runtime** | `/usr/lib/rustdesk-console/backend/rustdesk-console` (SEA) |
| **Frontend** | `/usr/lib/rustdesk-console/public/` |
| **Systemd unit** | `rustdesk-console.service` |
| **Configuration** | `/etc/rustdesk-console/backend.env` (Debian conffile) |
| **Data directory** | `/var/lib/rustdesk-console` |
| **Service account** | `rustdesk-console` (user and group) |

- **Dependencies**: Requires `libc6 (>= 2.36)`, `libstdc++6`, `libatomic1`, and `ca-certificates`.
- **Setup & startup**: Post-install creates the service user and data directory, and generates a random `JWT_SECRET` in `backend.env` whenever it is missing or empty. Before launching the backend, the systemd unit runs `rustdesk-console migrate` via `ExecStartPre`.
- **Upgrades & removal**: Your edits to `backend.env` are preserved across upgrades. `apt remove` keeps data and configuration; `apt purge` removes `/var/lib/rustdesk-console`, `/etc/rustdesk-console`, and the service account.

**Step-by-step guide:**

1. **Install the `.deb` package** (replace the filename with the version and architecture you downloaded, `amd64` or `arm64`):

   ```bash
   sudo apt update
   sudo apt install ./rustdesk-console_1.15.0-1.10.0_amd64.deb
   ```

   Then open `http://<host-ip>:21114/setup` in your browser to create the first administrator account.

2. **Check service status and logs**:

   ```bash
   sudo systemctl status rustdesk-console
   sudo journalctl -u rustdesk-console -f
   ```

3. **Edit configuration and restart**:

   ```bash
   sudo nano /etc/rustdesk-console/backend.env
   sudo systemctl restart rustdesk-console
   ```

4. **Upgrade**: Download and verify the newer `.deb` package, then install it directly over the existing version (configuration and data are kept, and migrations run automatically on restart):

   ```bash
   sudo apt install ./rustdesk-console_<new-version>_<arch>.deb
   ```

5. **Uninstall**:

   ```bash
   # Keep configuration (/etc/rustdesk-console) and data (/var/lib/rustdesk-console)
   sudo apt remove rustdesk-console

   # Completely remove package, configuration, data directory, and service account
   sudo apt purge rustdesk-console
   ```

### Synology DSM 7.2+ (`.spk`)

| Item | Value |
| :--- | :--- |
| **Package name** | `rustdesk-console` |
| **Architectures** | `x86_64`, `armv8` |
| **Minimum DSM** | `7.2-60085` |
| **Prerequisite** | `Node.js_v26` (`pkg_min_ver=26.13.1-2010`), installed and enabled |
| **Runtime** | `/var/packages/Node.js_v26/target/usr/local/bin/node` (app in `share/rustdesk-console`) |
| **Configuration** | `${SYNOPKG_PKGVAR}/backend.env` |
| **Data directory** | `${SYNOPKG_PKGVAR}` (typically `/var/packages/rustdesk-console/var`) |
| **Logs & PID** | `${SYNOPKG_PKGVAR}/rustdesk-console.log` and `${SYNOPKG_PKGVAR}/rustdesk-console.pid` |

- **Native addons**: Production dependencies are installed inside `node:26-bookworm`, and `sqlite3` is compiled from source there so the packaged binary does not depend on prebuilt addons that require a newer glibc.
- **Installation & permissions**: Install and enable `Node.js_v26` in Package Center first, then manually upload and install the `.spk`. Package scripts run as the unprivileged package user via `conf/privilege`; on install or upgrade, they copy the default environment file if missing and generate a random `JWT_SECRET`.
- **Service control & DSM integration**: The start script reads environment variables literally without shell expansion, runs `migrate`, starts the Node backend, tracks the PID file, and stops the process with `TERM` before falling back to `KILL`. Status checks follow DSM status exit codes (`0` running, `1` stale/dead PID, `3` not running, `4` unknown, `150` broken package). The DSM desktop shortcut and port `21114` firewall rule are registered via `app/config` and `app/rustdesk-console.sc`.

**Step-by-step guide:**

1. **Install and start `Node.js_v26`**: Open DSM **Package Center**, search for `Node.js_v26` (`26.13.1-2010` or newer), install it, and confirm its status is **Running**.
2. **Install the `.spk` package**: In **Package Center**, click **Manual Install**, upload the `.spk` matching your NAS CPU architecture (`x86_64` for Intel/AMD models, `armv8` for ARM64 models), and finish the wizard.
3. **Complete initial setup**: Open `http://<NAS-IP>:21114/setup` in your browser (or click the **RustDesk Console** shortcut on the DSM desktop) to create the first administrator account.
4. **Edit configuration and view logs (SSH)**: Configuration is stored at `/var/packages/rustdesk-console/var/backend.env` and logs are written to `/var/packages/rustdesk-console/var/rustdesk-console.log`. After editing `backend.env`, restart the package in **Package Center** or over SSH:

   ```bash
   sudo vi /var/packages/rustdesk-console/var/backend.env
   sudo synopkg restart rustdesk-console
   sudo tail -n 100 -f /var/packages/rustdesk-console/var/rustdesk-console.log
   ```

5. **Upgrade**: Download and verify the newer `.spk`, then upload it via **Package Center → Manual Install**. Existing `backend.env` and SQLite data in `/var/packages/rustdesk-console/var` are preserved, and migrations run automatically on startup.

### fnOS Native (`.fpk`)

| Item | Value |
| :--- | :--- |
| **Platform** | `x86`, `arm` |
| **Runtime** | SEA executable in `${TRIM_APPDEST}/backend/` |
| **Frontend** | Static files in `${TRIM_APPDEST}/public/` |
| **Configuration** | `${TRIM_PKGETC}/backend.env` |
| **Data directory** | `${TRIM_PKGVAR}` |
| **Logs & PID** | `${TRIM_PKGVAR}/rustdesk-console.log` and `${TRIM_PKGVAR}/rustdesk-console.pid` |

- **Isolation & defaults**: Runs as the dedicated `rustdesk-console` user with `PUBLIC_DIR=${TRIM_APPDEST}/public`, `DATA_DIR=${TRIM_PKGVAR}`, `DB_TYPE=sqlite`, `HOST=0.0.0.0`, and `PORT=${TRIM_SERVICE_PORT}`. No system Node.js, `curl`, or `wget` is required.
- **Setup & service control**: Install/upgrade scripts and `cmd/main` create a private config file and generate a random `JWT_SECRET` when missing. Startup runs `migrate` before launching the SEA binary; `cmd/main` implements `start`, `stop`, and `status` using a PID file and `TERM`-then-`KILL` shutdown.

**Step-by-step guide:**

1. **Download and verify**: Download `rustdesk-console-fnos-native-<arch>-<version>.fpk` matching your NAS CPU (`x86` or `arm`) together with `SHA256SUMS`, and verify the checksum.
2. **Install via App Center**: Open fnOS **App Center** → **Manual Install**, upload the `.fpk` file, and confirm the unsigned local installation.
3. **Complete initial setup**: Visit `http://<NAS-IP>:21114/setup` in your browser (or launch the desktop shortcut) to create the first administrator account.
4. **Edit configuration and view logs**: Configuration lives at `${TRIM_PKGETC}/backend.env` and runtime logs are written to `${TRIM_PKGVAR}/rustdesk-console.log`. After editing options such as `LOG_LEVEL` or `TRUSTED_PROXY`, stop and start **RustDesk Console** in **App Center** to apply changes (`PUBLIC_DIR`, `DATA_DIR`, `HOST`, `PORT`, and `DB_TYPE=sqlite` are managed by the package launcher).
5. **Upgrade**: Download and verify the newer `.fpk`, then upload it again via **App Center → Manual Install**. Existing configuration and data under `${TRIM_PKGVAR}` are preserved, and migrations run automatically on startup.

### fnOS Docker (`.fpk`)

| Item | Value |
| :--- | :--- |
| **Platform** | `all` |
| **Compose project** | `rustdesk-console` (`config/resource` → `app/docker/docker-compose.yaml`) |
| **Containers** | `rustdesk-console-fnos` and `rustdesk-console-web-fnos` |
| **Images** | Digest-pinned official backend and frontend images pulled at runtime |
| **Port mapping** | `${TRIM_SERVICE_PORT}:80` (web); backend listens internally on `3000` |
| **Configuration** | `${TRIM_PKGETC}/backend.env` (mode `0600`, random `JWT_SECRET`, Compose `env_file`) |
| **Data mount** | `${TRIM_PKGVAR}:/data` |
| **Internal proxy** | Web container proxies API requests to `http://backend:3000` |

- **Service control**: fnOS manages the Compose project directly. `cmd/main` returns immediately for `start`/`stop` and reports healthy `status` only when both containers are running.
- **Runtime defaults**: The backend runs with `TRUSTED_PROXY=true`, stores SQLite data in `/data`, and runs migrations automatically on startup. No local image builds and no `hbbs`/`hbbr` containers are included.

**Step-by-step guide:**

1. **Confirm Docker is running**: Ensure the fnOS Docker service is enabled and running, and that your NAS can pull official images from Docker Hub.
2. **Download and install**: Download `rustdesk-console-fnos-docker-<version>.fpk` and verify its SHA-256 checksum, then open fnOS **App Center** → **Manual Install** and upload the `.fpk`. On first start, fnOS automatically pulls the digest-pinned official backend and web images.
3. **Complete initial setup**: Wait until both containers (`rustdesk-console-fnos` and `rustdesk-console-web-fnos`) are running, then visit `http://<NAS-IP>:21114/setup` to create the first administrator account.
4. **Edit configuration and view logs**: Edit `${TRIM_PKGETC}/backend.env` for runtime options such as `LOG_LEVEL`, `DB_LOG`, or `DB_SLOW_QUERY_MS` (`DB_TYPE=sqlite`, `PORT=3000`, and `TRUSTED_PROXY=true` are set in the Compose file), then restart the app in **App Center**. View logs in the fnOS Docker app or over SSH with `docker logs -f rustdesk-console-fnos`.
5. **Upgrade**: Download and verify the newer `rustdesk-console-fnos-docker-<version>.fpk`, then upload it via **App Center → Manual Install**. Existing data under `${TRIM_PKGVAR}` and `${TRIM_PKGETC}/backend.env` are preserved.

> [!NOTE]
> `fnpack` builds unsigned `.fpk` packages using `fnpack build --nosign`. These files are intended for local or manual installation and testing only, and must **not** be submitted to the fnOS app store without being signed with a valid fnOS developer certificate.

---

## Static Frontend Hosting and Configuration

The backend serves the web frontend only when `PUBLIC_DIR` is explicitly set:

- **API & WebSocket isolation**: All `/api` requests (including URL-encoded, backslash, dot-segment, and mixed-case paths) go straight to NestJS routes and are never intercepted by static files or SPA fallback. The browser remote control WebSocket endpoint `/api/web-client/socket` uses the built-in backend gateway directly, with no extra proxy needed on same-origin packages.
- **Fallback rules**: Missing files under `/assets` and missing files with file extensions return `404`. Only extensionless `GET`/`HEAD` page routes outside `/api` and `/assets` fall back to `index.html`.

Static asset cache headers match the official frontend Nginx configuration:

| `Cache-Control` | Matched Assets |
| :--- | :--- |
| `no-store` | `index.html`, `sw.js`, `system-update-health.json`, `web-client-worker.json`, and SPA fallback responses |
| `public, max-age=31536000, immutable` | `js`, `wasm`, `css`, `png`, `jpg`, `jpeg`, `gif`, `ico`, `svg`, `woff`, `woff2`, `ttf`, `eot` |
| `no-cache` | All other static files |

Each package stores its own permission-restricted environment file:

| Package | Configuration Path |
| :--- | :--- |
| **Debian** | `/etc/rustdesk-console/backend.env` |
| **Synology DSM 7** | `${SYNOPKG_PKGVAR}/backend.env` |
| **fnOS Native** | `${TRIM_PKGETC}/backend.env` |
| **fnOS Docker** | `${TRIM_PKGETC}/backend.env` |

> [!IMPORTANT]
> A random 64-hex-character `JWT_SECRET` is generated automatically whenever it is missing or its effective value is empty (for example, quoted-empty). Keep `backend.env` private — rotating `JWT_SECRET` signs out all active sessions. Upgrades preserve your existing `backend.env` without overwriting your edits (if `JWT_SECRET` is missing or empty, a new one is generated; Synology packages also backfill any newly added default keys).

### Common `backend.env` Edits

When editing `backend.env`, **keep your existing `JWT_SECRET=...` line untouched** and restart the service after saving.

- **Change listening port or enable reverse-proxy headers** (Debian `.deb` and Synology `.spk`):

  ```ini
  PORT=21124
  TRUSTED_PROXY=true
  LOG_LEVEL=log
  # Keep the auto-generated JWT_SECRET line as-is
  ```

- **Configure MySQL / MariaDB for a fresh database** (Debian `.deb` and Synology `.spk`; fnOS `.fpk` packages use SQLite by default). Changing `DB_TYPE` runs schema migrations on the target database and does **not** migrate existing users or devices from SQLite — an existing installation will open as an empty instance requiring `/setup`, while the original data stays in the SQLite file:

  ```ini
  # Set to mysql or mariadb
  DB_TYPE=mysql
  DB_HOST=127.0.0.1
  DB_PORT=3306
  DB_USERNAME=rustdesk_console
  DB_PASSWORD=your-strong-password
  DB_DATABASE=rustdesk_console
  # Keep the auto-generated JWT_SECRET line as-is
  ```

---

## Versioning and Release Tags

Standalone package versions are derived automatically from the backend and frontend versions — there is no separate package version file to bump.

| Channel | `PACKAGE_VERSION` | Runtime Backend Version | `FNOS_VERSION` | Git Tag |
| :--- | :--- | :--- | :--- | :--- |
| **Stable** | `<backend>-<frontend>`<br>(e.g., `1.15.0-1.10.0`) | `<backend>`<br>(e.g., `1.15.0`) | `<backend>-<frontend-rev>`<br>(e.g., `1.15.0-11000`) | `packages-<backend>-<frontend>` (fixed release tag) |
| **Nightly** | `<backend>-<frontend>.<YYYYMMDD>`<br>(e.g., `1.15.0-1.10.0.20261227`) | `<backend>-nightly.<YYYYMMDD>`<br>(e.g., `1.15.0-nightly.20261227`) | `<backend>-<YYMMDD>`<br>(e.g., `1.15.0-261227`) | `packages-nightly` (rolling prerelease) |

- **Version sources**:
  - **Stable**: Uses the workflow's `backend_version` and `frontend_version` inputs. CI checks that both official stable GitHub Releases and tags exist, builds the backend from the release tag commit, verifies the frontend Release archive against its tag commit, and checks both Docker image revisions.
  - **Nightly**: Reads the backend base version from `package.json` at the backend `nightly` tag commit and the frontend base version from the frontend `nightly` archive's `release-metadata.json`. fnOS Docker pins the `nightly` image digests resolved during preparation after confirming both revisions match their `nightly` tag commits.
- **Where each version appears**: Package filenames, Git tags, Debian `Version`, and Synology `INFO` use `PACKAGE_VERSION`. Runtime backend metadata (`package.json`, `build-info.json`, and `release-metadata.json`) uses the runtime backend version.
- **fnOS version encoding (`FNOS_VERSION`)**: Because `fnpack` only accepts `x.y.z` or `x.y.z-r` with at most 6 digits per segment, stable frontend version `a.b.c` (each segment `0`–`99`) is encoded as `a * 10000 + b * 100 + c` (for example, `1.10.0` → `11000`), while Nightly uses `<YYMMDD>` (for example, `2026-12-27` → `261227`).
- **Format rules**: Every `PACKAGE_VERSION` segment is numeric, separated by `.`, `-`, or `_`, and stays within Synology's `0`–`2147483647` limit so it works on both Debian and Synology; `FNOS_VERSION` is validated separately for fnOS.
- **Tag separation**: Tags use the `packages-` prefix so the Console system updater never mistakes them for standard Console application releases. Package releases stay separate from the backend/frontend release tag series, never include `update-manifest.json`, and update `packages-nightly` only after a full build passes.

---

## Verification and Checksums

Every build job uploads its package together with a per-file `.sha256` checksum. The `bundle` job verifies every checksum, removes the temporary per-file `.sha256` files, requires all **seven** expected filenames for `PACKAGE_VERSION`, and generates a combined `SHA256SUMS` file in the `packages-bundle` artifact.

Published GitHub Releases contain all seven packages, `SHA256SUMS`, `packages-release.json` (recording component versions, source commits, image digests, verified image source commits, and the workflow run), and generated release notes. `make_latest` is disabled so package releases never override application releases as the latest release.

Verify downloaded packages before installing:

```bash
sha256sum --ignore-missing -c SHA256SUMS
```

---

## CI Workflow and Manual Builds

`.github/workflows/packages.yml` has no `push` trigger and must run on `refs/heads/main`. It runs on:

- **`workflow_dispatch`**: `channel: stable` (requires `backend_version` and `frontend_version`) or `channel: nightly` (optional `force`).
- **Daily schedule**: `18:00 UTC` (`02:00 CST`), after the official backend and frontend Nightly workflows finish, running on the `nightly` channel.

Architecture-specific native modules and binaries are built on separate `x86_64` and `arm64` runners. Build containers (`node:24-bookworm` for Debian and fnOS Native SEA, `node:26-bookworm` for Synology) are defined in `packaging/scripts/common.sh`, where `fnpack 1.3.4` is also verified by SHA-256 checksums. Debian builds fail automatically if any ELF binary requires a glibc symbol newer than `2.36`.

<details>
<summary>CI pipeline details (<code>prepare</code>, <code>bundle</code>, and <code>publish</code> jobs)</summary>

1. **`prepare`**:
   - Validates workflow inputs, resolves Docker Hub image digests, and checks that OCI revisions match the component commits.
   - For **stable**: confirms official GitHub Releases and tags exist and checks that the target `packages-*` tag or Release does not already exist.
   - Downloads and verifies the official frontend Release archive (`release-metadata.json` + GitHub asset SHA-256), then computes `PACKAGE_VERSION`, `FNOS_VERSION`, and the release tag.
   - For **Nightly**: resolves backend and frontend `nightly` tag commits, compares previous `packages-nightly` release metadata, confirms its existing tag and assets are complete, and skips builds if the backend commit and both image digests are unchanged (unless `force` is set).
   - Passes the prepared versions, commits, and digest-pinned image references to all build jobs; native backend builds export source from the selected backend commit rather than the current checkout tree, and fnOS Docker fills placeholders in its Compose template.
2. **`bundle`**:
   - Verifies all seven per-package `.sha256` files, deletes them, checks the exact seven filenames for `PACKAGE_VERSION`, and writes `SHA256SUMS` inside the `packages-bundle` artifact.
3. **`publish`**:
   - Runs only after all build and bundle jobs succeed.
   - Stable publishing fails if its tag or Release already exists; if publishing fails after creating the tag, the job cleans up the unpublished tag/Release so the same version can be retried.
   - Nightly updates `packages-nightly` and its prerelease in place only after full verification.
   - Uploads the seven packages, `SHA256SUMS`, and `packages-release.json`, with `make_latest` disabled.

</details>

<details>
<summary>Required build tools and manual build commands</summary>

### Required tools (Linux build host)

- `bash`, `curl`, `git`, `tar`, `gzip`, `sha256sum`, `python3`
- Docker
- `dpkg-deb` and `readelf` (or `objdump`) for Debian packages
- A build host matching the target architecture for ARM packages
- `gh` and `jq` (used by CI `prepare` and `publish` jobs)

### Environment setup

Build scripts compute `PACKAGE_VERSION`, `PACKAGE_TAG`, `BACKEND_RUNTIME_VERSION`, and `FNOS_VERSION` from `PACKAGE_CHANNEL`, the component versions, and (for Nightly) `NIGHTLY_DATE`. `SOURCE_COMMIT` picks the backend commit exported with `git archive` (run `git fetch --tags` first if needed); packaging scripts and templates come from the current checkout.

**Stable example:**

```bash
export PACKAGE_CHANNEL=stable
export BACKEND_VERSION=1.15.0
export FRONTEND_VERSION=1.10.0
export BACKEND_IMAGE="databk/rustdesk-console:${BACKEND_VERSION}@sha256:<digest>"
export FRONTEND_IMAGE="databk/rustdesk-console-web:${FRONTEND_VERSION}@sha256:<digest>"
export SOURCE_COMMIT="$(git rev-parse "${BACKEND_VERSION}^{commit}")"
```

**Nightly example:**

```bash
export PACKAGE_CHANNEL=nightly
export NIGHTLY_DATE="$(date -u +%Y%m%d)"
export BACKEND_VERSION=1.15.0   # package.json version at the selected nightly commit
export FRONTEND_VERSION=1.10.0  # frontend release-metadata.json version
export BACKEND_IMAGE="databk/rustdesk-console:nightly@sha256:<digest>"
export FRONTEND_IMAGE="databk/rustdesk-console-web:nightly@sha256:<digest>"
export SOURCE_COMMIT="$(git rev-parse nightly^{commit})"
```

### Build commands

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

</details>

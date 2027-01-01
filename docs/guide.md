# RustDesk Console Operations Guide

**English** · [简体中文](guide.zh-CN.md)

[Home](../README.md)

> [!NOTE]
> This guide is written for self-hosted operators and covers deployment options, environment variable configuration, initial setup, day-to-day administration, integrated `hbbs`/`hbbr` server management, browser remote control, one-click system updates, backup and restore, reverse proxy setup, and troubleshooting.
> For a project overview and quick start, see [README.md](../README.md). If any discrepancy exists between this guide and a dedicated topic document or the codebase, the dedicated topic document and latest code take precedence—issues and PRs are welcome.

## Table of Contents

- [Deployment Methods](#deployment-methods)
  - [Option 1: One-Click Installer (Linux / macOS, Recommended)](#option-1-one-click-installer-linux--macos-recommended)
  - [Option 2: Docker Compose (Manual Setup)](#option-2-docker-compose-manual-setup)
  - [Option 3: Standalone System Packages (Debian / Synology DSM 7 / fnOS)](#option-3-standalone-system-packages-debian--synology-dsm-7--fnos)
  - [Option 4: Docker CLI](#option-4-docker-cli)
  - [Option 5: Prebuilt Binaries and Linux systemd Installer](#option-5-prebuilt-binaries-and-linux-systemd-installer)
  - [Option 6: OpenWrt Native APK and LuCI](#option-6-openwrt-native-apk-and-luci)
  - [Option 7: Build from Source](#option-7-build-from-source)
- [Environment Variables Reference](#environment-variables-reference)
- [First Login and Initialization](#first-login-and-initialization)
- [Web UI Navigation Overview](#web-ui-navigation-overview)
- [Day-to-Day Operations](#day-to-day-operations)
- [Integrated hbbs / hbbr Server Management](#integrated-hbbs--hbbr-server-management)
- [Browser Remote Control (Web Client)](#browser-remote-control-web-client)
- [Custom Client Builds (GitHub Actions)](#custom-client-builds-github-actions)
- [System Updates](#system-updates)
- [Backup, Restore, and Database Migrations](#backup-restore-and-database-migrations)
- [Reverse Proxy and HTTPS](#reverse-proxy-and-https)
- [Troubleshooting and FAQ](#troubleshooting-and-faq)
- [Directory and Volume Layout](#directory-and-volume-layout)
- [Related Documentation](#related-documentation)

---

## Deployment Methods

| Method | Best For | Supported Databases | Web UI One-Click Update |
| :--- | :--- | :--- | :--- |
| **One-Click Installer (`install.sh`)** | Fast Linux / macOS setup & lifecycle management (Docker Compose or systemd) | SQLite / MySQL / MariaDB | ✅ Supported |
| **Docker Compose (Manual)** | Production primary choice on Linux Docker hosts | SQLite / MySQL / MariaDB | ✅ Supported (enable `updater` profile as needed) |
| **Standalone System Packages** | Debian/Armbian `.deb`, Synology DSM 7.2+ `.spk`, fnOS `.fpk` | SQLite / MySQL / MariaDB | ❌ Package upgrades |
| **Prebuilt binaries + `install-linux.sh`** | Fresh Linux + systemd hosts without Docker | SQLite / MySQL / MariaDB | ✅ Supported |
| **Manual Docker CLI** | Quick testing or custom orchestration | SQLite / MySQL / MariaDB | ❌ Manual updates |
| **Standalone SEA binaries** | Linux (glibc/musl), Windows x64, macOS (Intel / Apple Silicon) | SQLite / MySQL / MariaDB | ❌ Manual updates |
| **OpenWrt Native APK + LuCI** | OpenWrt 25.12+ routers (`x86_64` / `aarch64_generic`) | SQLite | ❌ Package manager updates |
| **Build from source** | Development, debugging, and customization | SQLite / MySQL / MariaDB | ❌ Manual updates |

> [!TIP]
> "Web UI One-Click Update" refers to administrator-triggered updates on the **System Update** page: it verifies the official stable release manifest and image SHA-256 digests, backs up data automatically, runs migrations, and rolls back automatically on failure. The application never upgrades itself automatically on startup.

### Option 1: One-Click Installer (Linux / macOS, Recommended)

[`install.sh`](../install.sh) at the repository root supports `x86_64` (`amd64`) and `arm64` (`aarch64`) hosts on Linux and macOS (Docker Desktop):

- **Interactive terminal configurator**: live `English` / `简体中文` switching, arrow-key navigation with direct field editing, contextual help panel, and live preview bar for both **Docker Compose** and **Linux systemd** deployments.
- **Existing-deployment management**: re-running on an installed host automatically detects the existing instance, compares its version against the latest stable release, and lets you update (without rewriting manual `.env` edits), inspect status/logs, restart, resume or clean incomplete setups, or run a two-stage safe uninstall (keeps `.env` and data by default; full wipe requires typing `DELETE`).
- **Non-interactive CLI mode**: pass `--yes`, `--dry-run`, and deployment flags for scripted installations.

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
```

**macOS (Docker Desktop)**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

Run non-interactively with CLI flags (see `sh install.sh --help` for all options):

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh -o install.sh
sudo sh install.sh --yes --profiles server,updater \
  --relay-address relay.example.com:21117
```

> [!TIP]
> **Ports & Proxy**: After installation, make sure port `21114` is open in your firewall / security group (plus `21115-21119` TCP and `21116` UDP if using the `server` profile), then open `http://<server-ip>:21114` to complete `/setup`; place an HTTPS reverse proxy in front for public production deployments. When using a proxy with `sudo`, run `sudo --preserve-env=HTTPS_PROXY,HTTP_PROXY,NO_PROXY sh`; pass secrets non-interactively via `DB_PASSWORD` / `CONSOLE_GITHUB_TOKEN`.

---

### Option 2: Docker Compose (Manual Setup)

#### 1. Prepare Files

Create a directory and download the configuration files (or manually download [`docker-compose.yml`](../docker-compose.yml) and [`.env.example`](../.env.example) into the same directory and copy `.env.example` to `.env`):

```bash
mkdir -p /opt/rustdesk-console && cd /opt/rustdesk-console
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
cp .env.example .env
```

#### 2. Configure `.env`

Uncomment and set the required session signing key:

```dotenv
# Generate a random key, e.g.: openssl rand -hex 32
JWT_SECRET=replace-with-a-long-random-string
```

> [!TIP]
> After startup, ensure port `21114` is open in your firewall / security group and visit `http://<server-ip>:21114` to complete `/setup`; for public production deployments, place an HTTPS reverse proxy in front of it.

#### 3. Start

```bash
docker compose up -d
```

By default, two containers start (`rustdesk-console` backend and `rustdesk-console-web` frontend). Once running, open:

```text
http://<server-ip>:21114
```

Your first visit redirects automatically to `/setup`, where you create the initial super administrator by entering a username, password, and optional profile details. In default mode, update manually with `docker compose pull && docker compose up -d` (the Console top-right header still shows new version notifications and release notes).

<details>
<summary>Optional: Enable Web UI one-click updates (<code>updater</code> profile)</summary>

Add to `.env`:

```dotenv
COMPOSE_PROFILES=updater
```

Run `docker compose up -d` again to start the dedicated `updater` container.

> [!WARNING]
> **About `/var/run/docker.sock`**: When `updater` is enabled, both `updater` and the temporary job container spawned during an update mount the host's `/var/run/docker.sock` to pull images and recreate containers via the Docker Engine API (the public-facing Console API container never mounts this socket). Mounting the Docker socket grants host-level container management privileges (even without `privileged`); protect your deployment directory, `.env`, and administrator credentials accordingly. If your environment forbids mounting the Docker socket into containers, leave `updater` disabled and update manually.

Common optional settings:

- `SYSTEM_UPDATE_BACKUP_RETENTION=3`: number of completed update backups retained automatically (default `3`; set to `0` or `unlimited` to disable pruning).
- `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`: required when using MySQL / MariaDB to confirm that the schema is dedicated exclusively to this application.

See [System Updates](#system-updates) and [System Updates & Recovery](system-update.md) for full preflight rules and disaster recovery.

</details>

<details>
<summary>Optional: Enable bundled RustDesk server (<code>server</code> profile — <code>databk/rustdesk-server</code>)</summary>

The `server` profile deploys this project's companion [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) image (`hbbs` and `hbbr` with a built-in `/v1` management API and Web Client P2P mode support), fully compatible with standard RustDesk clients.

Add the following to `.env` (use `COMPOSE_PROFILES=server,updater` to enable both the bundled server and Web UI one-click updates):

```dotenv
COMPOSE_PROFILES=server
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=replace-with-at-least-32-random-characters
```

After running `docker compose up -d`, sign in to Console, open **Settings → Server Management**, and enter the management URL `http://hbbs:21120` with the same `SERVER_MANAGEMENT_TOKEN`. See [Integrated hbbs / hbbr Server Management](#integrated-hbbs--hbbr-server-management) for port mappings and details.

</details>

<details>
<summary>Optional: Switch official image registry (Alibaba Cloud ACR / GHCR) and proxy</summary>

Set `CONSOLE_IMAGE_REGISTRY` in `.env` (registry hostname without a trailing slash; default `docker.io`) to switch the registry for `rustdesk-console`, `rustdesk-console-web`, and `updater` together (all support `linux/amd64` and `linux/arm64`):

```dotenv
# Docker Hub (default): docker.io
# GitHub Container Registry: ghcr.io
# Alibaba Cloud ACR (recommended in mainland China): crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
```

When direct access to GitHub is restricted (needed only if `updater` is enabled):

```dotenv
# Used only by `updater` to fetch GitHub release manifests (~2 KB); container images are still pulled by the host Docker daemon from the registry above
HTTPS_PROXY=http://192.168.1.2:7890
NO_PROXY=localhost,127.0.0.1
# Optional read-only token to raise GitHub API quota from 60/hr to 5,000/hr behind shared NAT/egress IPs
# GITHUB_TOKEN=
```

Run `docker compose up -d` again to apply `.env` changes.

</details>

<details>
<summary>Migrating from legacy 1.12.x Compose templates</summary>

If you previously deployed the legacy 3-container template using `docker-compose.override.yml`, follow the [migration steps](system-update.md#existing-3-container-compose-installations-112x) when moving to the current `docker-compose.yml` so stale `docker-compose.override.yml` digest pins are removed; otherwise Compose continues pinning old image digests, preventing manual updates or causing preflight `DEPLOYMENT_IMAGE_PINNED` errors.

</details>

#### 4. Production Notes

- Do not expose unencrypted port `21114` directly to the public Internet; place an HTTPS reverse proxy in front of it.
- Protect `.env`, `data/`, and recovery snapshots.
- The backend process runs as UID/GID `1000`; ensure `data/` is writable by UID/GID `1000`.

---

### Option 3: Standalone System Packages (Debian / Synology DSM 7 / fnOS)

Console-only system packages (containing the backend and official web UI, **without** `hbbs`/`hbbr`, listening on port `21114`) are published under `packages-*` tags on [Releases](https://github.com/databk/rustdesk-console/releases) alongside `SHA256SUMS`:

- **Debian / iNextOS / Armbian (`.deb`)**: `amd64` / `arm64` (glibc 2.36+), creates the `rustdesk-console` service user, systemd unit, and `/etc/rustdesk-console/backend.env`, running database migrations automatically on startup.
- **Synology DSM 7.2+ (`.spk`)**: `x86_64` / `armv8`, requires `Node.js_v26` from Package Center and registers both the DSM shortcut and firewall port rule.
- **fnOS Native and Docker (`.fpk`)**: Native builds (`x86` / `arm`) require no Node.js runtime; Docker builds (`all`) pull digest-pinned official images at runtime (both are unsigned and intended for manual installation).

Example installation on Debian / Armbian:

```bash
sha256sum --ignore-missing -c SHA256SUMS
sudo apt install ./rustdesk-console_<version>_amd64.deb
sudo systemctl status rustdesk-console
```

See [Standalone System Packages (Debian / Synology / fnOS)](../packaging/README.md) for platform paths, upgrade rules, and manual build instructions.

---

### Option 4: Docker CLI

Suitable for quick evaluation. Does not support Web UI one-click updates; update container images manually:

```bash
docker network create rustdesk-net

docker run -d \
  --name rustdesk-console \
  --network rustdesk-net \
  -e JWT_SECRET=your-super-secret-key \
  -e TRUSTED_PROXY=true \
  -v ./data:/data \
  databk/rustdesk-console:latest

docker run -d \
  --name rustdesk-console-web \
  --network rustdesk-net \
  -p 21114:80 \
  -e BACKEND_URL=http://rustdesk-console:3000 \
  databk/rustdesk-console-web:latest
```

Images are published to Docker Hub (`databk/rustdesk-console`), GHCR (`ghcr.io/databk/rustdesk-console`), and Alibaba Cloud ACR (`crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com/databk/rustdesk-console`) for both `linux/amd64` and `linux/arm64`.

---

### Option 5: Prebuilt Binaries and Linux systemd Installer

Every release provides SEA (Single Executable Application) archives with no preinstalled Node.js required:

- **Linux**: x64 / arm64 (both glibc and musl builds)
- **Windows**: x64
- **macOS**: x64 / arm64

Download the archive for your platform from [Releases](https://github.com/databk/rustdesk-console/releases) and verify its SHA-256 checksum; keep the extracted directory intact (including native addons and templates).

On a **fresh Linux + systemd host**, run `install.sh --mode systemd` or invoke the bundled installer from the extracted release directory to set up the backend, frontend, helper tools, and updater service together:

```bash
sudo ./deployment/install-linux.sh
```

Optional flags:

```bash
sudo ./deployment/install-linux.sh \
  --backend-tag <backend-tag> \
  --web-tag <web-tag> \
  --config <initial-config-file>
```

After installation, open `http://<host>:21114/setup` to create the super administrator. The installer requires a clean host layout and refuses to run if existing data, config, unit files, or release symlinks are present. See [Standard Linux installation](system-update.md#standard-linux-installation) for full details.

Standalone binary runs on Linux, Windows, and macOS use manual updates—back up your data and run migrations before starting the new version:

```bash
./rustdesk-console migrate
```

---

### Option 6: OpenWrt Native APK and LuCI

The repository includes native packaging definitions for OpenWrt 25.12+ APK feeds:

- `rustdesk-console`: Console backend, private Node runtime, and native web frontend managed by `procd` and configured via `UCI`; data persists by default under `/srv/rustdesk-console` (outside `/tmp`).
- `luci-app-rustdesk-console`: adds a **Services → RustDesk Console** configuration screen in LuCI with multi-language support (English, Simplified Chinese `zh_Hans`, Spanish, French, Portuguese, Russian, and more).

Validated targets include OpenWrt `25.12.6 / x86_64` (full end-to-end VM validation) and `25.12.6 / aarch64_generic` (full QEMU kernel boot and reboot persistence validation). Nightly builds publish OpenWrt APK packages automatically (stable-release automation and legacy IPK packages are not yet included).

For full build, installation, UCI configuration, and initial `/setup` instructions, see [openwrt/README.md](../openwrt/README.md).

---

### Option 7: Build from Source

Requirements: Node.js ≥ 20.0.0, npm ≥ 9.0.0.

```bash
git clone https://github.com/databk/rustdesk-console.git
cd rustdesk-console
npm install
cp .env.example .env
# Edit .env and set a random JWT_SECRET (e.g., openssl rand -hex 32)
npm run build
node dist/main.js migrate
npm run start:prod
```

This starts the backend API only. To serve the Web UI alongside it, deploy [`rustdesk-console-web`](https://github.com/databk/rustdesk-console-web) in front of the API or set `PUBLIC_DIR` in `.env` to a built frontend directory.

Common development commands:

| Command | Purpose |
| :--- | :--- |
| `npm run start:dev` | Start development server in watch mode |
| `npm run lint` | Run ESLint with auto-fix |
| `npm run format` | Format code with Prettier |
| `npm test` | Run unit tests |
| `npm run test:cov` | Run tests with coverage |
| `npm run test:e2e` | Run end-to-end tests |
| `npm run build` | Build production bundle |
| `npm run db:migrate` | Build and execute database migrations |
| `npm run db:show` | Show pending database migrations |

---

## Environment Variables Reference

See [`.env.example`](../.env.example) for the complete commented template.

### Core Settings

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | Backend HTTP listening port |
| `JWT_SECRET` | None (required in production) | JWT signing secret; rotate immediately if compromised to invalidate all active sessions |
| `LOG_LEVEL` | `log` | Minimum log level: `verbose`, `debug`, `log` (alias `info`), `warn` (alias `warning`), `error`, `fatal`; set `debug` temporarily for troubleshooting. See [logging.md](logging.md) |
| `DB_LOG` | `errors` | Database logging mode: `off`, `errors` (failures and slow queries), or `queries` (all SQL; also requires `LOG_LEVEL=debug`) |
| `DB_SLOW_QUERY_MS` | `1000` | Slow query threshold in milliseconds (`0` disables) |
| `TRUSTED_PROXY` | `false` (`true` in Compose) | Whether to trust `X-Forwarded-For` from reverse proxies (uses the rightmost entry). Enable only when all traffic arrives through a trusted proxy to prevent client IP spoofing |
| `DATA_DIR` | `./data` | Data directory storing the SQLite database, avatars, custom client build artifacts, and other business files |
| `PUBLIC_DIR` | Unset | Optional path to a built web frontend directory (`index.html` and assets). When set, the backend serves the SPA on the same origin as `/api` while keeping all `/api` routes handled by NestJS |

> [!NOTE]
> **Windows Device Clone Isolation** is managed dynamically in the Web UI under **Settings → General Settings → Device Clone Isolation** (or via `PUT /api/settings/general`) with no environment variable required. Multi-replica deployments sharing a database sync automatically within 60 seconds. See [clone-isolation.md](clone-isolation.md).

### Database

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DB_TYPE` | `sqlite` | `sqlite`, `mysql`, or `mariadb` |
| `DB_HOST` | `localhost` | MySQL / MariaDB host |
| `DB_PORT` | `3306` | MySQL / MariaDB port |
| `DB_USERNAME` | `root` | Database user (`rustdesk_console` in Compose) |
| `DB_PASSWORD` | Empty | Database password |
| `DB_DATABASE` | `rustdesk_console` | Database name |
| `DB_MIGRATE_ON_START` | `1` | Whether Docker containers run database migrations automatically on startup |

MySQL / MariaDB requirements:

- MySQL requires **8.0.13+**; MariaDB requires **10.6+** (**10.11+ / 11.x** if enabling Web UI one-click updates) and must use `DB_TYPE=mariadb` (distinct TypeORM dialect—do not use `mysql`).
- When enabling Web UI one-click updates with MySQL / MariaDB, explicitly set `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true` to confirm the schema is dedicated to Console.
- In multi-replica deployments, run migrations once externally and set `DB_MIGRATE_ON_START=0` on every replica.

### Compose, Image Registry, and Updater

| Variable | Description |
| :--- | :--- |
| `COMPOSE_PROFILES` | Controls optional services started alongside Console (backend + web UI):<br>• Unset (default): Console only, manual updates, pairs with any existing `hbbs`/`hbbr`<br>• `updater`: enables the standalone one-click updater (mounts `/var/run/docker.sock`)<br>• `server`: enables bundled `databk/rustdesk-server` (`hbbs` + `hbbr`)<br>• `server,updater`: enables both bundled server and one-click updater |
| `CONSOLE_IMAGE_REGISTRY` | Official container registry host (no trailing slash) for the three Console services; default `docker.io`, also supports `ghcr.io` or Alibaba Cloud ACR (`crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com`) |
| `RUSTDESK_RELAY_ADDRESS` | Public relay `host:port` advertised to RustDesk clients (required when `server` profile is active) |
| `SERVER_MANAGEMENT_TOKEN` | Shared management secret between Console and `databk/rustdesk-server`, at least 32 random characters (required when `server` profile is active) |
| `HTTPS_PROXY` / `NO_PROXY` | Passed through to `updater` and its temporary update worker to fetch official release manifests (~2 KB) when direct GitHub access is blocked; `HTTP_PROXY`/`ALL_PROXY` are stripped automatically so internal health checks and ACR image pulls are unaffected |
| `GITHUB_TOKEN` | Passed only to `updater` and sent exclusively to `api.github.com` (cleared from the business API container on startup); raises the GitHub API rate limit from 60/hr to 5,000/hr |
| `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA` | Confirms the MySQL / MariaDB schema is exclusive to Console (must be `true` for one-click MySQL updates) |
| `SYSTEM_UPDATE_BACKUP_RETENTION` | Number of completed update backups kept automatically; default `3` (set `0` or `unlimited` to disable pruning; active jobs and recovery artifacts are never pruned) |
| `SYSTEM_UPDATE_BACKEND_CONTAINER` / `SYSTEM_UPDATE_WEB_CONTAINER` | Non-Compose custom Docker topologies only: explicitly specifies backend/web container names |
| `SYSTEM_UPDATE_INSTALLATION` / `SYSTEM_UPDATE_SOCKET` / `SYSTEM_UPDATE_MAINTENANCE_FILE` / `SYSTEM_UPDATE_SOCKET_GID` | Internal updater paths and socket permissions auto-provisioned by standard installers; do not override in standard deployments |
| `SOURCE_COMMIT` | Commit identifier injected by official builds; do not override in production |

---

## First Login and Initialization

1. Open `http://<server-ip>:21114`; when the database is uninitialized, Console redirects automatically to `/setup`.
2. Enter a username, display name (optional), email (optional), and password to create the first super administrator and sign in immediately.
3. Once initialized, `/api/setup` returns a conflict and existing credentials are untouched.
4. Recommended post-setup steps:
   - Configure **SMTP** for email verification and password reset;
   - Configure **OIDC** SSO or **LDAP / Active Directory** (supports multi-host failover, TLS/mTLS options, and admin group mapping);
   - Configure and prioritize **Multi-Factor Authentication (MFA)** under **Account**: unifies Passkey (WebAuthn), TOTP authenticator apps, and email verification in a user-defined preference order (interactive method switching in browsers, automatic preference selection for native clients, and built-in self-lockout protection);
   - Create **Roles**, **User Groups**, and **Device Groups** following least privilege instead of sharing the super administrator account day to day.

> [!WARNING]
> If `/setup` reports that Console is already initialized and you have confirmed that **no administrator (`isAdmin`) row exists** in the database (for example, after accidentally deleting the admin record), back up the database first, limit port `21114` to trusted clients while re-initializing, delete the `key = 'setup.completedAt'` row from `system_settings`, and reload `/setup`. If an administrator row still exists, deleting `setup.completedAt` does not re-enable `/setup`; **never** delete this row to reset an existing administrator's password.

---

## Web UI Navigation Overview

The Web UI ships with built-in multi-language support (including English and Simplified Chinese), switchable from the login page and the top-right language menu:

| Section | Purpose |
| :--- | :--- |
| **Dashboard** | Fleet metrics for devices, connections, file transfers, alarms, and host resources |
| **Devices** | Device inventory, grouping, strategies, batch actions, and deleted devices & restore |
| **Address Books → Personal** | Personal address book private to the signed-in user |
| **Address Books → Shared** | Shared address books delegated to users or user groups |
| **Users** | Account management, enable/disable, security settings, forced logout, and user group membership |
| **Audit Logs → Connection** | Remote desktop connection history |
| **Audit Logs → File Transfer** | File transfer records (with CSV export) |
| **Audit Logs → Alarm** | Security alarm records |
| **Audit Logs → Console** | Administrative actions and web client session audits (with request ID, client IP, and User-Agent) |
| **Roles** | 37 fine-grained permissions with global or per-device-group scoping |
| **Strategies** | Device, user, and user-group strategy profiles |
| **Groups → User Groups** | User grouping and membership management |
| **Groups → Device Groups** | Device grouping for RBAC scoping and organization |
| **Settings → General Settings** | Site URL, watermark, default language, JWT lifetime, audit retention days, device clone isolation, and WebAuthn |
| **Settings → SMTP Configuration** | Outbound email settings and live connectivity test |
| **Settings → OIDC Providers** | Multi-provider OpenID Connect SSO configuration |
| **Settings → LDAP Configuration** | LDAP / Active Directory integration |
| **Settings → Web Client** | Browser remote-control gateway, WebRTC P2P, custom ICE servers, and live connectivity probe |
| **Settings → Server Management** | `hbbs` / `hbbr` management API connection settings |
| **Custom Clients** | GitHub Actions branded client builds and downloads |
| **System Update** | Web UI one-click updates and version checks |
| **Account** | Profile, password, and unified user-ordered MFA (Passkey / TOTP / Email) |

---

## Day-to-Day Operations

### Devices, Clone Isolation, and Deleted Device Restore

- Once RustDesk clients point their ID server to your `hbbs` and their API server to Console, heartbeats register them automatically.
- Supports server-side sorting, device-group scoping, batch operations, and forced disconnect (forced disconnect requires the client to be online with active heartbeats).
- **Windows Clone Isolation**: When OS imaging causes multiple machines to report the same `UUID` (for example, shared `MachineGuid`) with distinct RustDesk numeric IDs, enable **Device Clone Isolation** under **Settings → General Settings** to key devices by `(UUID, RustDesk ID)` without registry edits or client reinstalls. See [clone-isolation.md](clone-isolation.md).
- **Deleted Devices & One-Click Restore**: Deleting a device writes a record to `device_tombstones` so still-running endpoints cannot automatically re-register on their next heartbeat, replies `ID_DELETED` to sysinfo uploads to stop repeated retries, and coordinates with `hbbs` to ban and release the ID. Administrators can restore a device and lift its ban in one click from **Devices → Deleted devices**. See [device-tombstones.md](device-tombstones.md).

### Users, User Groups, and 37 Fine-Grained RBAC Permissions

- Each user belongs to one **User Group**; deleting a user group migrates its members to the default group and cleans up group-level address book shares. User groups and device groups are independent concepts.
- **Roles** combine 37 backend-owned permissions supporting either global scope or **per-device-group scope** (such as `devices.*`, `strategies.assign`, and `web_client.*`). Except for the system owner, regular users must be explicitly granted permissions.

### Address Books and Strategies

- Personal address books are visible only to their owner; shared address books can be shared with users or user groups, with color tags, notes, bulk import, and a recycle bin—always constrained by role and device-group scopes.
- Strategies can be assigned to devices, users, or user groups; conflicts resolve by priority and take effect via heartbeat (offline devices apply changes on their next heartbeat).

### Audit Streams and Retention Cleanup

- Connection, file transfer, security alarm, and console operational audits are stored across dedicated streams, with console audits recording request correlation IDs, client IP addresses, and User-Agent headers.
- Configure **Audit Retention Days** (`auditRetentionDays`) under **Settings → General Settings** to prune expired records automatically at midnight every day (set to `0` to disable pruning).

---

## Integrated hbbs / hbbr Server Management

This feature pairs with the [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) image (compatible with standard RustDesk client protocols and equipped with a built-in `/v1` management API). Console centrally manages node status, relay sessions, streaming logs, runtime configuration, and ban lists through `hbbs`'s management API; `hbbr` connects to `hbbs` over WebSocket to register and is proxied through it, so Console needs only **one URL and one token**—no extra per-node services and no `docker.sock` mount.

### Enable the Compose `server` Profile

Add the following to `.env` and run `docker compose up -d`:

```dotenv
COMPOSE_PROFILES=server
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=at-least-32-random-characters
```

Two additional containers start:

- **hbbs**: exposes the management API (`RD_MANAGEMENT_BIND=0.0.0.0:21120`), persisting keys, `db_v2.sqlite3`, and management data under `./data/server`.
- **hbbr**: registers via `ws://hbbs:21120/v1/control`, persisting its data under `./data/server-relay`.

### Connect in Console

Open **Settings → Server Management**:

| Field | Recommended Compose Value |
| :--- | :--- |
| Management URL (`hbbs` URL) | `http://hbbs:21120` |
| Management Token | Must match `SERVER_MANAGEMENT_TOKEN` in `.env` |
| Node ID | Identifier for this `hbbs` node (must not collide with relay `RD_RELAY_ID`) |
| Node Name | Custom display label in the UI |

Notes:

- After changing the token, update `.env`, recreate both `hbbs` and `hbbr` with `docker compose --profile server up -d`, and update the token saved in Console.
- The server image must include the management API (version greater than `1.0.1`).
- The device list remains grounded in Console's heartbeat inventory while automatically merging `hbbs` `GET /v1/peers` data to fill missing device IPs, reporting online status mismatch `diagnostics`, and surfacing read-only TCP congestion/socket diagnostics.

### Port Reference

| Port | Protocol | Purpose | Expose Publicly? |
| :--- | :--- | :--- | :--- |
| `21115` | TCP | NAT type testing | Optional |
| `21116` | TCP/UDP | ID registration and heartbeats | Yes |
| `21117` | TCP | Relay traffic | Yes |
| `21118` | TCP | WebSocket (ID) | Typically internal / reverse proxy only |
| `21119` | TCP | WebSocket (Relay) | Typically internal / reverse proxy only |
| `21120` | TCP | `hbbs` management API | **No** — Compose internal network only |

> [!WARNING]
> When migrating from an earlier `server` profile that mounted `/data` while the container working directory was `/root`, **do not** run `up`/`down`/`rm` or prune containers directly—doing so can permanently destroy `id_ed25519` keys and the peer database. Follow [Server management → Migrating an existing server profile](server-management.md#migrating-an-existing-server-profile) carefully to back up and migrate.

---

## Browser Remote Control (Web Client)

Web remote control issues short-lived one-time connection tokens from Console and forwards traffic through Console's built-in WebSocket gateway (`/api/web-client/socket`) to existing `hbbs`/`hbbr` servers. Remote passwords, video streams, chat, and file transfers stay end-to-end encrypted.

### Enablement Steps

1. Sign in as a super administrator and open **Settings → Web Client**.
2. Enter the backend WebSocket upstream URLs for `hbbs`/`hbbr` (within the same Compose network: `ws://hbbs:21118` and `ws://hbbr:21119`) and the server public key (`id_ed25519.pub`); leave Allowed Origins blank to inherit **Settings → General Settings → Site Frontend URL** automatically.
3. Click the built-in **Connectivity Probe** button to verify `hbbs`/`hbbr` handshake latency and reverse proxy `/api/web-client/socket` WebSocket Upgrade traversal.
4. Assign global or per-device-group permissions to roles as needed:
   - `web_client.connect`: start browser remote desktop sessions
   - `web_client.file_transfer`: use browser file transfer channels (requires `web_client.connect` in the same role)
   - `web_client.view_camera`: view remote cameras (requires `web_client.connect` in the same role)
5. *(Optional)* Enable **Web Client P2P mode (WebRTC direct acceleration)** and configure custom **STUN/TURN ICE servers**: relay mode works with vanilla OSS `hbbs`/`hbbr`, while P2P mode requires an `hbbs` supporting full WebRTC SDP and bidirectional Trickle ICE forwarding (a `databk/rustdesk-server` release with the complete Trickle ICE fix; `hbbr` needs no changes) together with RustDesk `1.5.0+` endpoints. When enabled, desktop sessions attempt direct P2P first and fall back automatically to relay mode (via Console) whenever the server, endpoint, or network path does not support direct P2P; file channels and camera sessions always use relay mode. Note that P2P data traffic does not pass through the Console gateway, so revoking permissions relies on the browser checking session status every 15 seconds; keep WebRTC P2P disabled if your compliance policy requires strict network-level forced disconnect.
6. Ensure your outer reverse proxy forwards WebSocket Upgrades for `/api/web-client/socket` while preserving the original `Origin` header (you do not need to expose `/ws/id` or `/ws/relay` publicly). To prevent browsers from connecting directly to `hbbs`/`hbbr` outside Console, close direct browser access on ports `21118`/`21119`.

For the full authorization model, security boundaries, and Nginx examples, see [Web Client Permissions, P2P & Audit](web-client-integration.md) and [Web Client Gateway Deployment](../deploy/web-client-gateway/README.md).

---

## Custom Client Builds (GitHub Actions)

Console uses a **GitHub Actions** build pipeline (targeting [`databk/rustdesk-generator`](https://github.com/databk/rustdesk-generator) by default), replacing the legacy Nexus builder:

- **Supported targets**: Windows (`x86_64` / `x86` / `aarch64`), Linux (`x86_64` / `aarch64` / `armv7`), macOS (`x86_64` / `aarch64`), Android (`aarch64` / `armv7` / `x86_64` / `universal`), iOS (`aarch64`), and all platforms (`all`).
- **Customization options**: custom app name and logo, preset password/salt, connection direction restrictions (incoming-only / outgoing-only / bidirectional), hiding or locking install, settings, account, address book, or TCP listener controls, custom download filename (`configName`), Ed25519 signing, and automatic background synchronization of GitHub Actions build status and artifacts.
- **Configuration**: administrators enter a GitHub token and target build repository (default `databk/rustdesk-generator`) on the **Custom Clients** settings page to submit build jobs.

---

## System Updates

Administrators trigger updates from the **System Update** page. The updater advances both backend and frontend to a compatible official stable release pair (skipping any component already at the target version).

Deployments supporting Web UI one-click updates:

- **Linux Docker** (Docker Engine API `1.41+` with `COMPOSE_PROFILES=updater` in `.env`, compatible with Docker Compose, Synology Container Manager, Portainer, and fnOS; requires official online `:latest` tags for backend, web UI, and `updater`, fixed host port mappings, and non-`--rm` standalone/Compose containers—not Swarm or Kubernetes)
- **Standard Linux + systemd installation** (`install-linux.sh`)

### Update Workflow

1. Preflight checks running containers/services, persistent mounts, official manifest, and image SHA-256 digests;
2. Downloads and verifies target artifacts;
3. Enables maintenance mode to block new business writes;
4. Backs up the database (SQLite Online Backup API / consistent MySQL dump) and `DATA_DIR` business files (leaving co-located `hbbs`/`hbbr` data untouched);
5. Switches to the target version and runs target database migrations;
6. Commits once health checks pass, or rolls back automatically whenever recoverable.

> [!CAUTION]
> If an update halts in `recovery_required`, **never** manually delete lock files, clear maintenance markers, or overwrite data directories. On Linux, run `sudo rustdesk-console-recover JOB_UUID`. On Docker, follow [System Updates & Recovery](system-update.md) using the same image version with `/data`, `updater-state`, `updater-ipc`, `updater-maintenance`, and `/var/run/docker.sock` mounted, passing `-e SYSTEM_UPDATE_STATE_DIR=/var/lib/rustdesk-console-updater/state --system-update-mode=recover --job-id=JOB_UUID`.

---

## Backup, Restore, and Database Migrations

### Backup

- **SQLite** (default `data/rustdesk-console.db`): Stop backend writes first, then copy the entire `DATA_DIR` (including `rustdesk-console.db`, any `-wal`/`-shm`/`-journal` sidecar files, avatars, and custom client build artifacts). For online backups, use the SQLite Online Backup API — never raw-copy an actively written database file.

  ```bash
  # Docker Compose deployment (run in the directory containing docker-compose.yml)
  docker compose stop rustdesk-console && { cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)"; cp_rc=$?; docker compose start rustdesk-console; start_rc=$?; test "$cp_rc" -eq 0 && test "$start_rc" -eq 0; }
  ```

  *(If the `server` profile is enabled, `./data/server` also contains the live `hbbs` SQLite database (`db_v2.sqlite3`). Stop `hbbs` and `hbbr` as well with `docker compose --profile server stop` before copying `./data`—and start them again afterward—or exclude `./data/server*` and back up those directories separately.)*

- **MySQL / MariaDB**: Export a consistent SQL dump of the `rustdesk_console` database with `mysqldump` (adjust host, user, and database name to match your `.env`), and back up the `DATA_DIR` business files alongside it.

  ```bash
  mysqldump -h 127.0.0.1 -u rustdesk_console -p --single-transaction --routines --triggers rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
  cp -a ./data "./data-files-backup-$(date +%Y%m%d-%H%M%S)"
  ```

### Restore and Migrations

Console refuses to start when pending migrations exist in order to prevent schema mismatches:

```bash
# Source deployment
node dist/main.js migrate
node dist/main.js show-migrations

# Standalone binary
./rustdesk-console migrate
./rustdesk-console show-migrations
```

Manual restore sequence: stop services → restore database and business files → run `migrate` → verify zero pending migrations with `show-migrations` → start services. For multi-replica MySQL/MariaDB deployments, run `migrate` once separately and set `DB_MIGRATE_ON_START=0` on every replica. See [database-migrations.md](database-migrations.md).

---

## Reverse Proxy and HTTPS

In production, terminate TLS in front of port `21114` using Nginx, Caddy, or Traefik and ensure your proxy:

- Enforces HTTPS and preserves `Host`, `X-Forwarded-For`, and `X-Forwarded-Proto`;
- Forwards WebSocket Upgrades on `/api/web-client/socket` with a long read timeout;
- Disables caching for API and WebSocket traffic;
- Never exposes the `21120` management port publicly.

Minimal Nginx example (adjust domain and certificate paths for your host):

```nginx
# Define in the http block:
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name console.example.com;

    ssl_certificate     /etc/letsencrypt/live/console.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/console.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:21114;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Web Client WebSocket forwarding
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
    }
}
```

> [!TIP]
> Console Web's Docker Nginx image and **v1.8.1+** official native frontend binaries already include `/api/web-client/socket` WebSocket Upgrade forwarding. If you still run a pre-v1.8.1 native frontend binary, route `/api/web-client/socket` directly from the outer reverse proxy to the Console backend while preserving the original `Origin` header.

---

## Troubleshooting and FAQ

### 1. Browser cannot reach port `21114`
- Verify `rustdesk-console-web` shows `running` in `docker compose ps`;
- Confirm host firewalls and cloud security groups allow port `21114`;
- Inspect `docker compose logs rustdesk-console-web` for startup errors.

### 2. Login reports invalid username or password
- For a brand-new installation, visit `http://<server-ip>:21114/setup` first to create the super administrator;
- Once a database exists, editing `.env` does not reset existing account credentials.

### 3. Device list is empty or devices always appear offline
- Confirm clients have their ID server pointed to your `hbbs` and their API server pointed to Console;
- Check that port `21116` (TCP/UDP) is open;
- Verify the device is not disabled, is not in **Deleted devices**, and that your role has `devices.view` covering its device group.

### 4. Server Management settings fail to save or show disabled
- For Compose deployments, enter the internal address `http://hbbs:21120` (not a public URL);
- Ensure the token is at least 32 characters and matches `SERVER_MANAGEMENT_TOKEN` in `.env` exactly; after changing it, recreate `hbbs` and `hbbr` with `docker compose --profile server up -d` and update the token in Console;
- Confirm your `databk/rustdesk-server` version is newer than `1.0.1`.

### 5. Relay nodes do not appear
- Verify `hbbr` can reach `ws://hbbs:21120/v1/control`;
- Ensure `RD_RELAY_ID` does not collide with the primary node ID;
- Check both `hbbs` and `hbbr` container logs.

### 6. Cannot trigger Web UI one-click updates
- On Docker, ensure `COMPOSE_PROFILES=updater` (or `server,updater`) is enabled, official online `:latest` stable tags are used, host ports are fixed, and `--rm` is not set (`:nightly`, offline environments, and private registries do not support Web UI one-click updates);
- On standard Linux deployments, ensure the host was installed via `install-linux.sh` and the installer-recorded config checksums under `/etc/rustdesk-console/` remain intact;
- On MySQL / MariaDB, set `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`.

### 7. Service fails to start after an upgrade
- Usually caused by pending database migrations. Restore your backup if needed, then run `migrate` once as described in [Backup, Restore, and Database Migrations](#backup-restore-and-database-migrations). Never delete the database or enable TypeORM `synchronize` to bypass migrations.

### 8. Web Client remote control connection fails
- Access Console over HTTPS (or a loopback Secure Context) and make sure Allowed Origins covers the exact browser origin;
- Ensure reverse proxies forward WebSocket Upgrades on `/api/web-client/socket`;
- Confirm the user's role includes `web_client.connect` for the target device group (plus `web_client.file_transfer` for file transfer and `web_client.view_camera` for camera viewing);
- Use the built-in connectivity probe under **Settings → Web Client** to pinpoint gateway or upstream issues; multi-instance deployments require session affinity.

### 9. Forgot administrator password
- If SMTP is configured, use **Forgot password** on the login screen;
- Without SMTP, the database stores only bcrypt hashes and cannot reveal the original password—restore a known-good backup or follow your operational recovery procedure rather than deleting `data/` and losing all fleet data.

### 10. How do I switch the Web UI language?
- Both the login screen and the top-right user menu include a built-in language switcher. Prefer the native UI language selector over full-page browser machine translation on settings, token, or key forms so field semantics are not distorted.

---

## Directory and Volume Layout

### Docker Compose Deployment

| Path / Volume | Purpose |
| :--- | :--- |
| `data/` | SQLite database, avatars, custom client build artifacts, and business files (UID/GID `1000`) |
| Volume `updater-state` (`/var/lib/rustdesk-console-updater`) | Root-owned private directory (`0700`) mounted only by `updater` and update job containers for plans, job logs, and recovery backups |
| Volume `updater-ipc` (`/run/rustdesk-console-updater`) | Dedicated Unix socket (`0660`, GID `1000`), mounted read-only by the backend container |
| Volume `updater-maintenance` (`/var/lib/rustdesk-console-maintenance`) | Maintenance mode status file (`maintenance.json`), mounted read-only by the backend container |
| `data/server/` | `hbbs` keys, `db_v2.sqlite3`, and management data |
| `data/server-relay/` | `hbbr` data and blacklist files |
| `.env` | Deployment configuration and secrets |

### Standard Linux systemd Installation

| Path | Purpose |
| :--- | :--- |
| `/opt/rustdesk-console/releases/` | Versioned release bundles |
| `/opt/rustdesk-console/current-*` | Symlinks to the active release |
| `/etc/rustdesk-console/` | Configuration files (`backend.env`, root-only) and installation metadata |
| `/var/lib/rustdesk-console/` | Business data |
| `/var/lib/rustdesk-console-updater/` | Update logs, backups, and job state |
| `/var/lib/rustdesk-console-maintenance/` | Maintenance mode status directory |
| `/run/rustdesk-console-updater/` | Updater IPC socket |

Fixed systemd unit names: `rustdesk-console-backend.service`, `rustdesk-console-web.service`, `rustdesk-console-updater.service`, and `rustdesk-console-update-job@.service`.

---

## Related Documentation

| Document | Topic |
| :--- | :--- |
| [README.md](../README.md) | Project overview, architecture, and quick start |
| [Standalone System Packages (Debian / Synology / fnOS)](../packaging/README.md) | `.deb`, `.spk`, `.fpk` package installation, versioning & build guide |
| [Server Management (`hbbs` / `hbbr`)](server-management.md) | `hbbs`/`hbbr` management, permissions, config lifecycle, and migration |
| [System Updates & Recovery](system-update.md) | Web UI one-click updates, preflight rules, backup, and recovery |
| [Database Migrations](database-migrations.md) | SQLite / MySQL / MariaDB migrations and multi-replica deployment |
| [Clone Isolation](clone-isolation.md) | Windows cloned client isolation |
| [Deleted Devices & Restore](device-tombstones.md) | Deleted device records and one-click restore |
| [Logging & Troubleshooting](logging.md) | Log levels, database logging, and troubleshooting commands |
| [User Groups API](user-groups-api.md) | User group CRUD, membership migration, and address-book sharing API |
| [Web Client Permissions, P2P & Audit](web-client-integration.md) | Browser remote control permissions, WebRTC P2P, and audit details |
| [Web Client Gateway Deployment](../deploy/web-client-gateway/README.md) | Nginx gateway deployment and browser access hardening |
| [Native OpenWrt Package](../openwrt/README.md) | OpenWrt native APK and LuCI build & installation guide |
| [Contributing](../CONTRIBUTING.md) | Development environment and contribution guidelines |

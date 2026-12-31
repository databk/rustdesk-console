<h1 align="center">
  <br>
  <a href="https://github.com/databk/rustdesk-console"><img src="https://raw.githubusercontent.com/rustdesk/rustdesk/master/res/logo.svg" alt="RustDesk Console" width="128" /></a>
  <br>
  RustDesk Console
  <br>
</h1>
<div align="center">

**Enterprise-grade management platform for the RustDesk ecosystem**

[![License](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Docker Pulls](https://img.shields.io/docker/pulls/databk/rustdesk-console.svg?logo=docker&logoColor=white)](https://hub.docker.com/r/databk/rustdesk-console)

**English** · [简体中文](README.zh-CN.md)

[Discord](https://discord.gg/vrQSJfqpwD) · [Frontend Project](https://github.com/databk/rustdesk-console-web)

</div>

---

## ✨ Highlights

<table>
<tr>
<td width="50%">

### 🔐 Authentication & Security
JWT tokens · TOTP 2FA · OIDC SSO · Passkey · Email verification · Rate limiting

</td>
<td width="50%">

### 📱 Device Management
Grouping · Status tracking · Strategy assignment · Batch operations · Force disconnect

</td>
</tr>
<tr>
<td width="50%">

### 📋 Address Book
Personal & shared books · Tag organization · Peer management · Access rules

</td>
<td width="50%">

### 🎯 Strategy Configuration
Device / user / group assignment · Priority resolution · Heartbeat delivery

</td>
</tr>
<tr>
<td width="50%">

### 📊 Dashboard & Analytics
Overview statistics · Trend analysis · Real-time monitoring · Multi-metric support

</td>
<td width="50%">

### 🔍 Audit & Compliance
Connection · File transfer · Security alarm · Console operation logging

</td>
</tr>
</table>

## 🖼️ Screenshots

<table>
<tr>
<td><img src="docs/images/Dashboard.png" alt="Dashboard" /></td>
<td><img src="docs/images/Devices.png" alt="Device Management" /></td>
</tr>
<tr>
<td><img src="docs/images/Personal Adress Book.png" alt="Address Book" /></td>
<td><img src="docs/images/File Transfer Logs.png" alt="File Transfer Audit" /></td>
</tr>
</table>

## 🚀 Quick Start

> **Administrator account**: on first start, open the web UI and complete the setup form at `/setup` to create the administrator.

### One-Click Install (Linux / macOS)

Supports `x86_64` (`amd64`) and `arm64` (`aarch64`) hosts, launching a bilingual (`English` / `简体中文`) full-screen interactive configurator (with in-place field editing, live contextual details, preview bar, and automatic existing-deployment management — Docker Compose: updates preserving `.env`, status/logs, restarts, resuming or cleaning incomplete setups, and two-stage safe uninstall defaulting to keep-data with `DELETE`-confirmed full wipe; Linux systemd: status/logs, restarts, and update/recovery guidance) or non-interactive CLI setup (`--yes`, with optional `--lang`) for both **Docker Compose** (Docker Hub / GHCR / Alibaba Cloud ACR, optional `server` and `updater` profiles) and **Linux systemd** (`glibc` and `musl`, verifying `update-manifest.json` and archive SHA-256 before running `deployment/install-linux.sh`).

> **Before first start**: restrict access to port `21114` (for example to localhost or a trusted LAN) until first-run setup at `/setup` is complete. In Docker mode only, you can also choose `127.0.0.1:21114` in the wizard or pass `--port 127.0.0.1:21114` to bind to localhost only. In Linux systemd mode there is no `--port` option and the web service listens on `0.0.0.0:21114` immediately on start, so restrict port `21114` via host firewall or security group before running the installer.

```bash
# Linux (installs to /opt/rustdesk-console by default)
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh

# macOS with Docker Desktop (no sudo; installs to ~/rustdesk-console by default)
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

To inspect the script before executing, or run non-interactively (see `sh install.sh --help` for all options):

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh -o install.sh
sudo sh install.sh --yes --profiles server,updater --relay-address relay.example.com:21117
```

### Docker (Recommended)

Download [`docker-compose.yml`](docker-compose.yml) and [`.env.example`](.env.example) into a directory on the Linux Docker host, then create a protected `.env` file:

```bash
cp .env.example .env
chmod 600 .env
```

Uncomment and set the required secret in `.env`:

```dotenv
# Generate a random secret, e.g. `openssl rand -hex 32`
JWT_SECRET=replace-with-a-long-random-secret
```

> **Before first start**: restrict access to port `21114` (for example to localhost or a trusted LAN) until first-run setup at `/setup` is complete, so that only you can create the administrator account.

Start the deployment:

```bash
docker compose up -d
```

By default this starts two containers (`rustdesk-console` backend and `rustdesk-console-web` web UI). Open `http://localhost:21114` and complete the first-run setup to create the administrator account. Update manually with `docker compose pull && docker compose up -d` (version checks and release notes stay active in the UI, and startup never auto-upgrades). Expand the sections below for optional services or custom registries; run `docker compose up -d` again after editing `.env`.

> If setup reports that the console is already initialized but no administrator can sign in (for example after the owner row was deleted manually), back up the database, restrict access to port `21114` again until setup finishes, remove the `setup.completedAt` row from `system_settings`, and reload `/setup`. Do not delete this marker to reset an existing administrator password.

<details>
<summary>Optional: WebUI one-click updates (<code>updater</code> profile)</summary>

Add the following to `.env` and run `docker compose up -d` to start the dedicated `updater` container for coordinated WebUI updates (manifest & digest verification, automatic backup, migration, and rollback on failure):

```dotenv
COMPOSE_PROFILES=updater
```

> **About `/var/run/docker.sock`**: Enabling `updater` mounts `/var/run/docker.sock` into the `updater` container (and its short-lived update job container) so it can pull images and recreate managed containers via the Docker Engine API. The internet-facing API container (`rustdesk-console`) never mounts it. Because Docker socket access grants host container management privileges even without `privileged: true`, protect your deployment directory, `.env`, and administrator credentials — or keep `updater` disabled and update manually if your environment restricts Docker socket mounts.

Optional settings:

- `SYSTEM_UPDATE_BACKUP_RETENTION=3` — completed update backups kept in `updater-state` (default `3`; set `0` or `unlimited` to disable pruning).
- `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true` — required for MySQL/MariaDB to confirm the schema is dedicated exclusively to RustDesk Console.

See [Managed system updates](docs/system-update.md) for prerequisites and recovery.

</details>

<details>
<summary>Optional: Bundled RustDesk server (<code>server</code> profile — <code>databk/rustdesk-server</code>)</summary>

The `server` profile deploys this project's [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) image (`hbbs` and `hbbr`), fully compatible with standard RustDesk clients.

**Why use `databk/rustdesk-server` instead of vanilla open-source `hbbs`/`hbbr`?**

- **Built-in management API (`/v1`)**: vanilla open-source `hbbs`/`hbbr` have no control API; `databk/rustdesk-server` enables Console's **Server Management** UI to inspect node/relay status, view and disconnect active relay sessions, stream logs, edit and apply runtime configuration, and centrally sync device-ID/IP ban lists.
- **Zero-agent relay orchestration**: `hbbr` registers to `hbbs` over an outbound WebSocket, so Console manages all nodes through one URL and token with no per-node agents and no Docker socket mount.
- **Integrated device lifecycle & diagnostics**: deleting a device in Console releases its ID at `hbbs`, and `hbbs` registrations enrich missing device IPs and online diagnostics.
- **Seamless Web Client & update isolation**: works directly with Console's authenticated Web Client gateway inside the Compose network, while keeping `./data/server` and `./data/server-relay` untouched during Console updates.

Add the following to `.env` (or use `COMPOSE_PROFILES=server,updater` to enable both):

```dotenv
COMPOSE_PROFILES=server
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=replace-with-at-least-32-random-chars
```

Run `docker compose up -d`, then configure `http://hbbs:21120` and the same token in **Settings → Server Management**. See [Server management](docs/server-management.md) for ports and details.

</details>

<details>
<summary>Optional: Official image registry (GHCR / Alibaba Cloud ACR) & proxy</summary>

Set `CONSOLE_IMAGE_REGISTRY` (registry hostname without a trailing slash; default `docker.io`) in `.env` to switch `rustdesk-console`, `rustdesk-console-web`, and `updater` together (`linux/amd64` and `linux/arm64`):

```dotenv
# Docker Hub (default): docker.io
# GitHub Container Registry: ghcr.io
# Alibaba Cloud ACR: crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
CONSOLE_IMAGE_REGISTRY=ghcr.io
```

When `updater` is enabled behind a restricted network:

```dotenv
# Used by `updater` to fetch GitHub release manifests (~2 KB); image pulls still use the host Docker daemon and registry above
HTTPS_PROXY=http://192.168.1.2:7890
NO_PROXY=localhost,127.0.0.1
# Optional: raises GitHub Releases API quota from 60/hr to 5,000/hr (sent only to api.github.com)
# GITHUB_TOKEN=
```

</details>

<details>
<summary>Upgrading from a legacy 1.12.x Compose template</summary>

If you switch from an older 3-container Compose template that created `docker-compose.override.yml`, remove the leftover override file following [the migration steps](docs/system-update.md#existing-3-container-compose-installations-112x); otherwise Compose keeps loading the old pinned image digests and upgrades will not take effect.

</details>

See [Managed system updates](docs/system-update.md), [Server management](docs/server-management.md), and [Logging](docs/logging.md) for full operational details. The backend API runs as UID/GID 1000.

<details>
<summary>📋 Docker CLI (without Compose)</summary>

This manual layout uses the original version check and manual update process. Use the standard Compose deployment above for managed system updates.

```bash
docker network create rustdesk-net

docker run -d \
  --name rustdesk-console \
  --network rustdesk-net \
  -e JWT_SECRET=your-super-secret-key \
  -v ./data:/data \
  databk/rustdesk-console:latest

docker run -d \
  --name rustdesk-console-web \
  --network rustdesk-net \
  -p 21114:80 \
  -e BACKEND_URL=http://rustdesk-console:3000 \
  databk/rustdesk-console-web:latest
```

</details>

### Pre-built Binaries

Each release ships complete Single Executable Application (SEA) archives for Linux (x64/arm64), Windows (x64), and macOS (x64/arm64). Download the archive matching your CPU and, on Linux, libc from the [Releases page](https://github.com/databk/rustdesk-console/releases), and verify its published SHA-256. Preserve the full extracted directory, including native modules and templates; no separate Node.js runtime is required.

For a fresh standard Linux installation booted with systemd, run `sudo ./deployment/install-linux.sh` from the extracted backend bundle. It installs the backend, frontend, required tools and updater service together. After installation, open `http://<host>:21114/setup` to create the administrator account. See [the installation and recovery guide](docs/system-update.md#standard-linux-installation) for configuration.

Direct executable launches, source deployments and Windows/macOS installations retain manual updates.
For a manual launch, run `./rustdesk-console migrate` before starting the executable. Back up an existing database before upgrading; see [database migrations](docs/database-migrations.md).

<details>
<summary>🔧 Build from Source</summary>

```bash
git clone https://github.com/databk/rustdesk-console.git
cd rustdesk-console
npm install
cp .env.example .env
# Edit .env with your configuration
npm run build
node dist/main.js migrate
npm run start:prod
```

**Requirements**: Node.js ≥ 20.0.0, npm ≥ 9.0.0

</details>

### OpenWrt native packages

[OpenWrt build and installation instructions](openwrt/README.md) cover APK
packages with procd, UCI and LuCI integration. OpenWrt 25.12.6 x86_64 has been
validated on a running router VM; aarch64_generic has passed QEMU tests but
still needs physical-device validation. Packages currently require a local SDK
build; automated release publishing and IPK support are not included yet.

## 🖥️ Integrated hbbs / hbbr management

See [Server management](docs/server-management.md) for the authenticated server APIs, hub-and-spoke server topology, server permissions, the Compose server profile and CI validation.

## 🛠️ Tech Stack

`NestJS 11` · `TypeScript` · `TypeORM 0.3` · `SQLite` · `JWT` · `Passport.js` · `bcryptjs` · `otplib` · `Nodemailer` · `sharp` · `openid-client`

## 🤝 Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, coding conventions, and contribution guidelines.

---

<p align="center">
  <strong>Built with ❤️ using NestJS | Data Block</strong>
</p>

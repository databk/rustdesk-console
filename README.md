<div align="center">

<a href="https://github.com/databk/rustdesk-console">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/header-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/header-light.svg" />
    <img src="docs/images/header-light.svg" alt="RustDesk Console" width="460" />
  </picture>
</a>

**Self-hosted management platform for the RustDesk ecosystem**

Compatible with standard RustDesk clients — manage devices, users, RBAC permissions, browser remote control with WebRTC P2P, `hbbs`/`hbbr` servers, and custom client builds in one place.

[![Release](https://img.shields.io/github/v/release/databk/rustdesk-console?style=flat-square&logo=github&color=2563eb)](https://github.com/databk/rustdesk-console/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/databk/rustdesk-console/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI)](https://github.com/databk/rustdesk-console/actions/workflows/ci.yml)
[![Docker Pulls](https://img.shields.io/docker/pulls/databk/rustdesk-console?style=flat-square&logo=docker&logoColor=white&color=0284c7)](https://hub.docker.com/r/databk/rustdesk-console)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-16a34a?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-AGPL--3.0-4f46e5?style=flat-square)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-Community-5865f2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/vrQSJfqpwD)

**English** · [简体中文](README.zh-CN.md)

[Operations Guide](docs/guide.md) · [Web UI](https://github.com/databk/rustdesk-console-web) · [Releases](https://github.com/databk/rustdesk-console/releases) · [Discord](https://discord.gg/vrQSJfqpwD)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/Dashboard-Dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/Dashboard.png" />
  <img src="docs/images/Dashboard.png" alt="RustDesk Console Dashboard" width="100%" />
</picture>

</div>

---

> [!TIP]
> Looking for the full environment variable reference, Nginx HTTPS reverse proxy configuration, backup/restore steps, or FAQ? See the **[Operations Guide (docs/guide.md)](docs/guide.md)**.

<a id="features"></a>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🔐 Authentication & Security
Browser-based initial admin setup, OIDC single sign-on, LDAP / Active Directory integration (with failover and group mapping), flexible two-factor authentication (Passkey, TOTP, Email with custom order and lockout protection), password recovery, and login rate limiting.

</td>
<td width="50%" valign="top">

### 🛡️ RBAC & Access Control
37 granular permissions separated into global and device-group scopes. Manage user groups, device groups, and custom roles independently, with instant session revocation and forced logout.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🌐 Browser Remote Control & WebRTC P2P
Control desktops, transfer files, and view cameras directly from the browser with separate per-capability permissions. Relay mode works with vanilla OSS servers; optional Web Client P2P mode (paired with `databk/rustdesk-server` and RustDesk `1.5.0+` endpoints) adds WebRTC direct acceleration, custom STUN/TURN, live quality monitoring, and connectivity checks.

</td>
<td width="50%" valign="top">

### 🖥️ Integrated `hbbs` / `hbbr` Management
Monitor server health and live logs, edit configuration online, disconnect active relay sessions, and sync Device-ID / IP ban rules across nodes without installing extra services on each node.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📱 Device Management & Clone Isolation
Organize devices into groups with batch actions and priority-based policy delivery. Automatically isolates cloned Windows machines with duplicate IDs and protects deleted devices with one-click restore.

</td>
<td width="50%" valign="top">

### 📦 Custom Client Builder
Integrates with [`databk/rustdesk-generator`](https://github.com/databk/rustdesk-generator) on GitHub Actions to build custom Windows, Linux, macOS, Android, and iOS installers with custom branding, preset passwords, locked settings, custom filenames, and signing.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📋 Personal & Shared Address Books
Manage personal and team-shared address books with user or group permissions, color tags, aliases, notes, bulk import, recycle bin, and one-click browser launch.

</td>
<td width="50%" valign="top">

### 📊 Dashboard, Audit & Operations
Real-time overview dashboard plus four audit trails (connections, file transfers with CSV export, alarms, and console operations) with automatic retention cleanup. Supports SQLite, MySQL 8, and MariaDB with WebUI one-click updates.

</td>
</tr>
</table>

<a id="screenshots"></a>

## 🖼️ Screenshots

<p align="center">
  <img src="docs/images/Devices.png" alt="Device Management" width="49%" />
  <img src="docs/images/Personal%20Adress%20Book.png" alt="Personal &amp; Shared Address Books" width="49%" />
  <br />
  <sub><strong>Left:</strong> Device inventory, online status, groups &amp; strategies &nbsp;·&nbsp; <strong>Right:</strong> Personal &amp; shared address books with color tags and browser connect</sub>
</p>

<p align="center">
  <img src="docs/images/File%20Transfer%20Logs.png" alt="File Transfer Audit Logs" width="49%" />
  <img src="docs/images/Roles.png" alt="RBAC Role Management" width="49%" />
  <br />
  <sub><strong>Left:</strong> File transfer audit logs with CSV export &nbsp;·&nbsp; <strong>Right:</strong> RBAC role list and fine-grained permission management</sub>
</p>

<p align="center">
  <img src="docs/images/Server-Management.png" alt="Integrated hbbs / hbbr Management" width="49%" />
  <img src="docs/images/Custom-Clients.png" alt="Custom Client Builder" width="49%" />
  <br />
  <sub><strong>Left:</strong> Integrated <code>hbbs</code> / <code>hbbr</code> server management &nbsp;·&nbsp; <strong>Right:</strong> GitHub Actions custom client builder</sub>
</p>

<p align="center">
  <img src="docs/images/Web-Client-Settings.png" alt="Web Client Gateway &amp; Connectivity Probe" width="49%" />
  <img src="docs/images/Web-Client-Session.png" alt="Browser Remote Control with WebRTC P2P" width="49%" />
  <br />
  <sub><strong>Left:</strong> Web Client gateway link status &amp; live connectivity probe &nbsp;·&nbsp; <strong>Right:</strong> Browser remote desktop session, top toolbar &amp; live P2P quality monitor</sub>
</p>

<a id="architecture"></a>

## 🏗️ Architecture

RustDesk Console stays compatible with standard RustDesk clients. Start with the basic deployment alongside an existing `hbbs`/`hbbr` server, or pair it with our companion `databk/rustdesk-server`, `databk/rustdesk-generator`, and WebUI updater as needed.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/architecture-light.svg" />
    <img src="docs/images/architecture-light.svg" alt="RustDesk Console Architecture" width="100%" />
  </picture>
</p>

<a id="quick-start"></a>

## 🚀 Quick Start

### ⚡ 1. One-Click Install (Linux / macOS, Recommended)

Supports Linux and macOS (`amd64` / `arm64`). Runs an interactive English / Chinese wizard for **Docker Compose** or **Linux systemd**, and re-running manages updates, logs, and uninstalls ([`install.sh`](install.sh)):

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
```

**macOS (Docker Desktop)**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

> [!TIP]
> **Ports & Access**: After installation, make sure port `21114` is open in your firewall / security group (plus `21115-21119` TCP and `21116` UDP if using the bundled `server` profile), then visit `http://<server-ip>:21114` to create the initial administrator. For public production use, place an HTTPS reverse proxy in front of it.

<details>
<summary>Non-interactive CLI flags &amp; usage (<code>install.sh --help</code>)</summary>

Run non-interactively with CLI flags:

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh -o install.sh
# Example: enable bundled server and WebUI one-click updates
sudo sh install.sh --yes --profiles server,updater \
  --relay-address relay.example.com:21117
```

| Flag | Description |
| :--- | :--- |
| `--lang <zh\|en>` | Installer UI language (interactive picker by default; CLI default `en`) |
| `--mode <auto\|docker\|systemd>` | Deployment mode (non-interactive defaults to `docker`) |
| `-y, --yes` / `--dry-run` | Accept defaults non-interactively / preview plan without changing the host |
| `--dir <path>` / `--port <port\|ip:port>` | Install dir &amp; bind/port (defaults: `/opt/rustdesk-console`, `~/rustdesk-console` on macOS, `21114`) |
| `--registry <docker\|ghcr\|acr>` | Official container registry (`docker.io`, `ghcr.io`, or Alibaba Cloud ACR) |
| `--profiles <none\|server\|updater\|server,updater>` | Enable optional profiles; `server` requires `--relay-address <host:port>` |
| `--db-type <sqlite\|mysql\|mariadb>` | Database engine (pass MySQL/MariaDB password via `DB_PASSWORD` env var) |
| `--install-docker` / `--no-start` | Install Docker Engine automatically if missing (Linux root) / write files without starting |

</details>

---

### 🐳 2. Manual Docker Compose

If you prefer managing [`docker-compose.yml`](docker-compose.yml) and `.env` directly:

1. Create a directory and download the configuration files (or manually download [`docker-compose.yml`](docker-compose.yml) and [`.env.example`](.env.example) into the same directory and copy `.env.example` to `.env`):

```bash
mkdir -p rustdesk-console && cd rustdesk-console
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
cp .env.example .env
```

2. Edit `.env`, uncomment and set a strong random `JWT_SECRET`:

```dotenv
# Generate a random secret, e.g. `openssl rand -hex 32`
JWT_SECRET=replace-with-a-long-random-secret
```

3. Start the deployment:

```bash
docker compose up -d
```

> [!NOTE]
> By default this starts the web UI (`rustdesk-console-web`) and backend (`rustdesk-console`) containers. Open `http://<host>:21114` to complete `/setup` and create the initial administrator account. To upgrade manually later, run `docker compose pull && docker compose up -d`.

---

### ⚙️ 3. Optional `.env` Configuration (Profiles & Registries)

To enable the bundled RustDesk server (`server`), WebUI one-click updates (`updater`), or switch official image registries, add the needed settings to `.env` and run `docker compose up -d` again. Combine multiple profiles on one comma-separated `COMPOSE_PROFILES` line:

```dotenv
# Optional services (choose one value, or omit to run Console only):
#   server         - Bundled databk/rustdesk-server (hbbs + hbbr)
#   updater        - WebUI one-click updates
#   server,updater - Enable both
COMPOSE_PROFILES=server,updater

# Required only when COMPOSE_PROFILES includes `server`:
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=replace-with-at-least-32-random-chars

# Optional: switch official registry for backend, web UI, and updater (default: docker.io; amd64 & arm64)
#   ghcr.io                                                    - GitHub Container Registry
#   crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com - Alibaba Cloud ACR
CONSOLE_IMAGE_REGISTRY=ghcr.io
```

---

### 🖥️ 4. Optional Service: `server` (Bundled `databk/rustdesk-server`)

Adding `server` to `COMPOSE_PROFILES` deploys [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) (`hbbs` + `hbbr`) alongside Console. It stays fully compatible with standard RustDesk clients while adding built-in management features and Web Client P2P mode support:

| Capability | Vanilla OSS `hbbs` / `hbbr` | Bundled `databk/rustdesk-server` (`server`) |
| :--- | :---: | :--- |
| Standard RustDesk protocol & Web Client relay | ✅ | ✅ Full compatibility |
| Web Client P2P mode | ❌ | ✅ Browser direct P2P (`hbbs` adds WebRTC SDP & bidirectional Trickle ICE forwarding; requires RustDesk `1.5.0+` endpoints; vanilla OSS falls back to relay mode) |
| Built-in `/v1` management API & Web UI | ❌ | ✅ Node status, config editor & live logs |
| Multi-relay (`hbbr`) management | ❌ | ✅ Auto-registers with `hbbs` (no extra per-node services required) |
| Active relay sessions & IP/ID bans | ❌ | ✅ Disconnect sessions and sync ban rules across all relays |
| Device deletion & presence diagnostics | ❌ | ✅ Releases/bans ID on delete, fills device IPs & flags presence mismatches |

After startup, open **Settings → Server Management** in Console and enter `http://hbbs:21120` with the same `SERVER_MANAGEMENT_TOKEN` from `.env`. See [Server Management](docs/server-management.md) for ports and advanced setup.

---

### 🔄 5. Optional Service: `updater` (WebUI One-Click Updates)

Adding `updater` to `COMPOSE_PROFILES` lets administrators check for new releases and run one-click upgrades directly from the Console UI — verifying official manifests and SHA-256 digests, backing up data, running migrations, and rolling back automatically on failure. When disabled, the UI still shows update notifications and you can upgrade manually with `docker compose pull && docker compose up -d`.

Copy any of the following optional parameters into `.env` as needed:

```dotenv
# Number of completed update backups to keep (default: 3; set 0 or unlimited to keep all)
SYSTEM_UPDATE_BACKUP_RETENTION=3

# Required for MySQL / MariaDB to confirm this schema is dedicated to Console
SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true

# Proxy for GitHub release manifest checks (~2 KB) when direct access is restricted
# (Does not affect Docker image pulls)
HTTPS_PROXY=http://192.168.1.2:7890
NO_PROXY=localhost,127.0.0.1

# Optional read-only GitHub token to raise API rate limit from 60/hr to 5,000/hr
GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx
```

> [!WARNING]
> **Docker socket notice**: The separate `updater` container mounts `/var/run/docker.sock` to recreate containers during upgrades (the public-facing Console API container itself never mounts it). If you prefer not to mount the Docker socket, keep `updater` disabled and update manually. See [System Updates & Recovery](docs/system-update.md).

<details>
<summary>Troubleshooting: <code>/setup</code> recovery &amp; legacy <code>1.12.x</code> migration</summary>

- **Recovering `/setup`**: If `/setup` reports already initialized with no usable admin, back up the DB, delete `key = 'setup.completedAt'` from `system_settings`, and reload `/setup`. Do not use this to reset an existing admin password.
- **Legacy `1.12.x` 3-container Compose**: Remove leftover `docker-compose.override.yml` per [the migration steps](docs/system-update.md#existing-3-container-compose-installations-112x).

</details>

<a id="deployment-options"></a>

## 📦 Other Deployment Methods

Alongside **One-Click Install** and **Docker Compose** above, choose whichever installation method matches your host:

| Method | Best For | One-Click Updates | Detailed Guide |
| :--- | :--- | :---: | :--- |
| **One-Click Installer (`install.sh`)** | Fast Linux / macOS setup & lifecycle management (Docker Compose or systemd) | ✅ | See above · [Operations Guide](docs/guide.md) |
| **Docker Compose (Manual)** | Linux production hosts (Docker Hub / GHCR / ACR) | ✅ (`updater`) | See above · [Operations Guide](docs/guide.md) |
| **Standalone Packages (Debian / Synology / fnOS)** | Debian/Armbian `.deb`, Synology DSM 7.2+ `.spk`, fnOS `.fpk` | ❌ | [Standalone Packages](packaging/README.md) |
| **Linux systemd Installer (Offline Bundle)** | Fresh Linux + systemd hosts without Docker | ✅ | [Standard Linux Install](docs/system-update.md#standard-linux-installation) |
| **Standalone SEA Binaries** | Linux (glibc/musl), Windows x64, macOS (x64/arm64); no Node.js needed | ❌ | [Releases](https://github.com/databk/rustdesk-console/releases) · [Migrations](docs/database-migrations.md) |
| **OpenWrt Native APK + LuCI** | OpenWrt 25.12+ routers (`x86_64` / `aarch64_generic`; nightly APK builds) | ❌ | [OpenWrt Guide](openwrt/README.md) |
| **Docker CLI / Source** | Custom Docker orchestration, testing, or development (`Node.js >= 20`) | ❌ | [Operations Guide](docs/guide.md#option-4-docker-cli) · [Contributing](CONTRIBUTING.md) |

### 📦 Standalone System Packages (Debian / Synology DSM 7 / fnOS)

Console-only packages bundling the backend and official web UI (**without** `hbbs`/`hbbr`, listening on port `21114`) are published under `packages-*` tags on [Releases](https://github.com/databk/rustdesk-console/releases) with `SHA256SUMS`:

| Target | Architectures | Package Filename | Notes |
| :--- | :--- | :--- | :--- |
| **Debian / iNextOS / Armbian** | `amd64`, `arm64` | `rustdesk-console_<ver>_<arch>.deb` | glibc 2.36+; includes systemd service and automatic migrations |
| **Synology DSM 7.2+** | `x86_64`, `armv8` | `rustdesk-console-<arch>-<ver>-0001.spk` | Requires `Node.js_v26` from Package Center |
| **fnOS Native** | `x86`, `arm` | `rustdesk-console-fnos-native-<arch>-<ver>.fpk` | Self-contained, no Node.js required (manual install) |
| **fnOS Docker** | `all` (x86_64 / arm64) | `rustdesk-console-fnos-docker-<ver>.fpk` | Pulls official images at startup (manual install) |

Example installation on Debian / Armbian:

```bash
sudo apt install ./rustdesk-console_<ver>_amd64.deb
sudo systemctl status rustdesk-console
```

After installation, open `http://<host>:21114/setup` to create the initial administrator account. See [Standalone Packages](packaging/README.md) for Synology Package Center, fnOS installation, and manual build instructions.

### 🐧 Linux systemd Installer

For fresh Linux + systemd hosts. Run the one-click installer with systemd mode (`sudo sh install.sh --mode systemd`), or download and extract the release bundle from [Releases](https://github.com/databk/rustdesk-console/releases) manually:

```bash
# Standard installation (requires a clean host layout)
sudo ./deployment/install-linux.sh

# Optional flags for specific versions or initial config:
# sudo ./deployment/install-linux.sh --backend-tag <version> --web-tag <version> --config <config-file>
```

After installation, visit `http://<host>:21114/setup` to create the initial administrator (see [Standard Linux Install](docs/system-update.md#standard-linux-installation)).

### 💻 Standalone SEA Binaries (Linux / Windows / macOS)

Every release on [Releases](https://github.com/databk/rustdesk-console/releases) includes self-contained archives requiring no Node.js installation (Linux glibc/musl x64/arm64, Windows x64, macOS x64/arm64). Extract the archive, configure `.env`, and run migrations before starting or upgrading:

```bash
./rustdesk-console migrate
./rustdesk-console
```

### 📡 OpenWrt Native APK + LuCI (25.12+)

Native OpenWrt 25.12+ APK packages (`rustdesk-console` and multi-language `luci-app-rustdesk-console`), verified on `x86_64` VM and `aarch64_generic` QEMU (nightly workflow builds APKs automatically; see [OpenWrt Guide](openwrt/README.md) for build and configuration details):

```sh
# 1. Install matching APK packages on OpenWrt 25.12+
apk update
apk --allow-untrusted add ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk

# 2. Bind to the router LAN IP and start (replace with your LAN IP)
uci set rustdesk-console.main.bind_addr='192.168.1.1'
uci set rustdesk-console.main.enabled='1'
uci commit rustdesk-console
/etc/init.d/rustdesk-console start
```

### 🐳 Docker CLI (without Compose)

For quick testing or custom container orchestration (published to Docker Hub, GHCR, and Alibaba Cloud ACR for `amd64` / `arm64`; update manually by pulling new images):

```bash
docker network create rustdesk-net

docker run -d \
  --name rustdesk-console \
  --network rustdesk-net \
  -e JWT_SECRET=replace-with-a-long-random-secret \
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

### 🛠️ Build from Source

Requires `Node.js >= 20.0.0` and `npm >= 9.0.0` (see [Contributing](CONTRIBUTING.md) for dev workflow and guidelines):

```bash
git clone https://github.com/databk/rustdesk-console.git
cd rustdesk-console
npm install && cp .env.example .env
# Edit .env and set a random JWT_SECRET (e.g., openssl rand -hex 32)
npm run build && node dist/main.js migrate && npm run start:prod
```

<a id="related-projects"></a>

## 🧩 Related Projects

| Repository / Image | Role | Description |
| :--- | :--- | :--- |
| [`databk/rustdesk-console`](https://github.com/databk/rustdesk-console) | Backend *(this repo)* | NestJS API, Auth/RBAC, Web Client gateway, one-click updater & migrations |
| [`databk/rustdesk-console-web`](https://github.com/databk/rustdesk-console-web) | Web Frontend | Multi-language UI with embedded browser remote client & light/dark themes |
| [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) | Companion Server | Protocol-compatible `hbbs`/`hbbr` with `/v1` management API & WebRTC signaling |
| [`databk/rustdesk-generator`](https://github.com/databk/rustdesk-generator) | Client Builder | GitHub Actions build workflow for 5-platform branded RustDesk clients |

<a id="documentation"></a>

## 📚 Documentation

All guides are available in both English and Simplified Chinese (switch languages at the top of any document):

| Document | Topic |
| :--- | :--- |
| **[Operations Guide](docs/guide.md)** | Full deployment reference, env vars, HTTPS Nginx proxy, backup/restore & FAQ |
| [Standalone System Packages (Debian / Synology / fnOS)](packaging/README.md) | `.deb`, `.spk`, `.fpk` package installation, versioning & build guide |
| [Web Client Permissions, P2P & Audit](docs/web-client-integration.md) | Browser remote control permissions, WebRTC P2P security boundaries & audit trail |
| [Web Client Gateway Deployment](deploy/web-client-gateway/README.md) | Reverse proxy WebSocket forwarding & browser access hardening |
| [Server Management (`hbbs` / `hbbr`)](docs/server-management.md) | Server architecture, permissions, config lifecycle & legacy layout migration |
| [System Updates & Recovery](docs/system-update.md) | Docker & systemd one-click updates, preflight checks, backup & recovery |
| [Database Migrations](docs/database-migrations.md) | SQLite / MySQL 8 / MariaDB 10.6+ migration rules & multi-replica setup |
| [Clone Isolation](docs/clone-isolation.md) | Handling cloned Windows clients with duplicate UUIDs |
| [Deleted Devices & Restore](docs/device-tombstones.md) | Deleted device records, `ID_DELETED` handling & one-click restore |
| [Logging & Troubleshooting](docs/logging.md) | `LOG_LEVEL`, SQL slow-query logging & diagnostic commands |
| [User Groups API](docs/user-groups-api.md) | User group CRUD, bulk membership moves & address-book grants |
| [OpenWrt Packaging](openwrt/README.md) | Native APK + LuCI build, install, UCI config & VM validation |
| [Contributing](CONTRIBUTING.md) | Development setup, code style & Conventional Commits |

## 🛠️ Tech Stack & License

`NestJS 11` · `TypeScript` · `TypeORM 0.3` · `SQLite` · `MySQL 8` · `MariaDB 10.6+` · `JWT & Passport` · `WebAuthn / Passkey` · `TOTP` · `OIDC` · `LDAP (ldapts)` · `WebSocket (ws)` · `Node SEA`

- **Security**: Report vulnerabilities privately via [GitHub Security Advisories](https://github.com/databk/rustdesk-console/security/advisories/new).
- **License**: Released under [AGPL-3.0](LICENSE).

## 📈 Star History

<a href="https://www.star-history.com/#databk/rustdesk-console&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=databk/rustdesk-console&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=databk/rustdesk-console&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=databk/rustdesk-console&type=Date" />
  </picture>
</a>

---

<p align="center">
  <strong>Built with ❤️ by Data Block</strong>
</p>

# RustDesk Server Management (hbbs / hbbr)

**English** · [简体中文](server-management.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

Console manages `hbbs` and all connected `hbbr` relays through a single connection to the `hbbs` management API (`/v1`). When you use the web UI, requests go to Console's NestJS backend (`/api/servers`), which checks your login and server permissions before forwarding to `hbbs`. Each `hbbr` relay connects out to `hbbs` over WebSocket so `hbbs` can forward actions to it. This means the entire setup only needs one URL and one token—no per-node agents, no shared management volume, and no server credentials ever sent to the browser. Standard RustDesk clients remain fully compatible.

---

## Compose Deployment with the `server` Profile

Follow these four steps to run `databk/rustdesk-server` (`hbbs` and `hbbr`) alongside Console using Docker Compose.

### Step 1: Prepare Directory and Config Files

For a fresh deployment, create a directory and download the official Compose file and `.env.example`:

```bash
mkdir -p rustdesk-console && cd rustdesk-console
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
cp .env.example .env
```

*(Fallback: copy [`docker-compose.yml`](../docker-compose.yml) and [`.env.example`](../.env.example) directly from this repository into the same directory and rename `.env.example` to `.env`. If you already deployed Console with the official `docker-compose.yml`, stay in your existing directory and edit your existing `.env` in Step 2.)*

### Step 2: Generate Secrets and Edit `.env`

Run `openssl rand -hex 32` twice—once for `JWT_SECRET` (skip if your existing `.env` already sets one) and once for `SERVER_MANAGEMENT_TOKEN` (must be at least 32 random characters; passed into `hbbs`/`hbbr` as `RD_MANAGEMENT_TOKEN`):

```bash
# 1) Generate JWT_SECRET (if starting fresh)
openssl rand -hex 32

# 2) Generate SERVER_MANAGEMENT_TOKEN (at least 32 random characters)
openssl rand -hex 32
```

Edit `.env` with your public relay address and the generated secrets:

```dotenv
# Required: secret key for Console login sessions
JWT_SECRET=replace-with-first-openssl-rand-hex-32-output

# Enable bundled hbbs + hbbr containers
COMPOSE_PROFILES=server
# Or combine with WebUI one-click updates:
# COMPOSE_PROFILES=server,updater

# Public relay host:port advertised to RustDesk clients
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117

# Shared management token (>= 32 random chars) used by Console, hbbs, and hbbr
SERVER_MANAGEMENT_TOKEN=replace-with-second-openssl-rand-hex-32-output
```

Keep `COMPOSE_PROFILES` in `.env` rather than passing it only on the command line so every future `docker compose` command manages the same services. When `server` is not in `COMPOSE_PROFILES`, `hbbs` and `hbbr` stay off and expose no ports.

### Step 3: Open Firewall Ports, Start Services, and Get the Public Key

Open the required ports in your server firewall or cloud security group:

- `21114` (TCP) — Console web UI (put an HTTPS reverse proxy in front of port `21114` for public internet access)
- `21115`, `21116`, `21117`, `21118`, `21119` (TCP) — RustDesk `hbbs` and `hbbr` services
- `21116` (UDP) — RustDesk ID registration and NAT traversal

*(Management port `21120` listens only inside the Compose network and does not need a firewall rule.)*

Start the stack, confirm all containers are `Up`, check server logs, and print the generated server public key:

```bash
docker compose up -d
docker compose ps
docker compose logs --tail 50 hbbs hbbr
cat ./data/server/id_ed25519.pub
```

Save the output of `cat ./data/server/id_ed25519.pub`—this is the **Key** you enter into RustDesk desktop clients (alongside your server domain/IP) and into Console's Web Client settings. If this is a fresh Console install, open `http://<server-ip>:21114/setup` to create the initial administrator account.

### Step 4: Connect `hbbs` in Console

Console stores the server management connection in its database. Sign in as a super administrator, open **Settings → Server Management**, and fill in the fields:

| Field | Value (Compose `server` profile) | Notes |
| :--- | :--- | :--- |
| **Management URL** | `http://hbbs:21120` | Leave blank to disable server management |
| **Management Token** | Same value as `SERVER_MANAGEMENT_TOKEN` in `.env` | If changed later, update `.env`, recreate `hbbs` and `hbbr` with `docker compose --profile server up -d`, and update Console so both sides match |
| **Node ID** | `primary` (or any unique ID such as `local`) | Should differ from `RD_RELAY_ID` on your relays |
| **Node Name** | e.g. `Primary Server` | Display label shown in the UI |

Click **Save**, then open the **Server Management** page and confirm that both your primary `hbbs` node and relay `relay-1` show as online.

> [!NOTE]
> The `hbbs` and `hbbr` containers write to `./data/server` and `./data/server-relay` as `root`, and Console updates never touch either directory. Server management is completely separate from the optional `updater` profile—neither Console's backend nor server management mounts `/var/run/docker.sock`, and the updater never starts, stops, or upgrades `hbbs`/`hbbr`.

### Containers & Storage

The `server` profile uses the `databk/rustdesk-server` image and requires a release newer than `1.0.1` (which includes the management API). Enabling it adds two containers:

- **`hbbs`**: Turns on the management API with `RD_MANAGEMENT_BIND`, `RD_MANAGEMENT_TOKEN`, and `RD_MANAGEMENT_DIR` (stored inside `./data/server`).
- **`hbbr`**: Connects out to `hbbs` via `RD_HBBS_API_URL=ws://hbbs:21120/v1/control` using the same `RD_MANAGEMENT_TOKEN` (a WebSocket URL including `/v1/control`). Its node ID comes from `RD_RELAY_ID` and its public relay address from `RD_RELAY_ADDRESS`.
  - **Multiple relays**: Add extra `hbbr` services with distinct `RD_RELAY_ID` values that differ from the primary server ID in Console Settings (see the YAML example below). Even if a relay registers with the same ID as the primary server, Console lists it separately as `relay:<id>` (such as `relay:local`) so it will not hide the primary server or mix its sessions into the primary server view.
  - **URL formats**: Server `1.1.0` only accepts a WebSocket URL (`ws://` or `wss://`). Version `1.1.1` and newer also accept `http://` or `https://` and automatically convert it to the matching WebSocket scheme with `/v1/control`, so either format works.

Both services explicitly set `working_dir` and `HOME` to `/data`, so all keys, databases, blacklists/blocklists, and files stored under `HOME` (such as `.config`) stay inside their host mount directories. Setting `RD_MANAGEMENT_DIR` alone does not move keys or the peer database.

| Service | Host Mount Directory | Container Path | Stored Files | Ports |
| :--- | :--- | :--- | :--- | :--- |
| **`hbbs`** | `./data/server` | `/data` | `id_ed25519`, `id_ed25519.pub`, `db_v2.sqlite3`, `management/` JSON, `.config` | `21115`, `21116` (TCP/UDP), `21118` (TCP); management port `21120` is internal to Compose only |
| **`hbbr`** | `./data/server-relay` | `/data` | `blacklist.txt`, `blocklist.txt`, `.management/` JSON, `.config` | `21117`, `21119` (TCP) |

### Optional: Add a Second `hbbr` Relay

To register an additional relay node (`relay-2`) with `hbbs`, add a `hbbr-2` service block matching `hbbr` with its own `RD_RELAY_ID`, `RD_RELAY_ADDRESS`, and data directory:

```yaml
  hbbr-2:
    image: databk/rustdesk-server:latest
    profiles: [server]
    container_name: hbbr-2
    command: ['hbbr']
    working_dir: /data
    restart: unless-stopped
    environment:
      HOME: /data
      RD_HBBS_API_URL: ws://hbbs:21120/v1/control
      RD_MANAGEMENT_TOKEN: ${SERVER_MANAGEMENT_TOKEN:-}
      RD_RELAY_ID: relay-2
      # Same-host example using non-conflicting host ports 21127/21129;
      # on a separate relay host, use standard 21117:21117 and 21119:21119 instead.
      RD_RELAY_ADDRESS: relay2.example.com:21127
    ports:
      - '21127:21117'
      - '21129:21119'
    volumes:
      - ./data/server-relay-2:/data
    networks:
      - rustdesk
```

- **Same host**: Keep distinct host ports (such as `21127:21117` and `21129:21119`), open them in the firewall, and set `RD_RELAY_ADDRESS` to the matching host port.
- **Separate relay host**: Keep the standard `21117:21117` and `21119:21119` ports and set `RD_RELAY_ADDRESS` to `<relay2-host>:21117`. Because the default `docker-compose.yml` does not publish `hbbs` port `21120`, expose `21120` only on a trusted private/VPN interface (for example, `10.0.0.10:21120:21120`) or behind an access-controlled TLS reverse proxy before setting `RD_HBBS_API_URL` (`ws://...` over VPN or `wss://...`), and never expose `21120` to untrusted networks.

Start the new relay and verify `relay-2` appears online under **Server Management**:

```bash
docker compose up -d hbbr-2
docker compose logs --tail 50 hbbr-2
```

---

## Migrating an existing server profile

Older Compose files mounted `/data`, while the classic image used `/root` as its working directory and `HOME`. On those setups, keys (`id_ed25519`, `id_ed25519.pub`), the peer database (`db_v2.sqlite3`), and relay files may still live inside the old containers instead of the host mount directories.

> [!CAUTION]
> **Back up before recreating containers.** Schedule a short maintenance window and do **not** run `up`, `down`, `rm`, an image upgrade, or `docker container prune` until you copy the files out of the old containers—recreating them first can permanently wipe your server key pair and peer records. Keep the old containers and images until every verification step passes. The backup contains private keys, database records, and container credentials, so keep it strictly private.

The steps below assume the default older layout. If you changed `DB_URL`, `RD_MANAGEMENT_DIR`, `working_dir`, `HOME`, startup arguments, or mounts, inspect your existing containers first and adjust the source paths to match.

<details>
<summary>Full 3-step migration guide for older <code>server</code> profiles (backup, Python recovery script &amp; checks)</summary>

Run these commands from your installation directory using a POSIX shell, Docker Compose, and Python 3, with permission to read the data directories and write to the existing host mount directories.

#### Step 1: Record container IDs, stop the services, and back up both `/root` and `/data`

Stop `hbbs` and `hbbr` without removing them, and copy **both** the old `/root` directories inside the containers and the existing `/data` host mounts into a private backup folder. A stopped SQLite database must be copied together with any `-wal`, `-shm`, or `-journal` files:

```sh
set -eu
hbbs_id="$(docker compose --profile server ps --all --quiet hbbs)"
hbbr_id="$(docker compose --profile server ps --all --quiet hbbr)"
test -n "$hbbs_id" && test -n "$hbbr_id"
umask 077
backup="$PWD/server-migration-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir "$backup"
mkdir "$backup/hbbs-root" "$backup/hbbs-data" "$backup/hbbr-root" "$backup/hbbr-data"
docker container inspect "$hbbs_id" "$hbbr_id" > "$backup/containers.json"
docker compose --profile server stop hbbs hbbr
test "$(docker container inspect --format '{{.State.Running}}' "$hbbs_id")" = false
test "$(docker container inspect --format '{{.State.Running}}' "$hbbr_id")" = false
docker cp "$hbbs_id:/root/." "$backup/hbbs-root"
docker cp "$hbbs_id:/data/." "$backup/hbbs-data"
docker cp "$hbbr_id:/root/." "$backup/hbbr-root"
docker cp "$hbbr_id:/data/." "$backup/hbbr-data"
```

#### Step 2: Copy the server files into the host mount directories

This script checks **every** destination before copying anything, refuses symlinks and pre-existing files, leaves the existing `hbbs` `management` folder untouched, and verifies the copied key SHA-256 hashes and SQLite contents.

If it stops on a conflict, keep both backups, inspect the keys and databases by hand, and decide which copy to keep before moving on. Never overwrite a key pair, merge databases, or copy `hbbs`'s `db_v2.sqlite3` over Console's `./data/rustdesk-console.db`.

```sh
python3 - "$backup" "$PWD/data" <<'PY'
import hashlib
import os
import pathlib
import shutil
import sqlite3
import sys
from contextlib import closing

backup, data = (pathlib.Path(arg).resolve() for arg in sys.argv[1:])
required = ('id_ed25519', 'id_ed25519.pub', 'db_v2.sqlite3')
for name in required:
    if not (backup / 'hbbs-root' / name).is_file():
        raise SystemExit(f'Missing original hbbs file: {name}; inspect the old layout')
groups = (
    ('hbbs-root', 'server', (*required, 'db_v2.sqlite3-wal',
     'db_v2.sqlite3-shm', 'db_v2.sqlite3-journal', '.config')),
    ('hbbr-root', 'server-relay', ('.management', '.config',
     'blacklist.txt', 'blocklist.txt')),
)
copies = []
for source, target, names in groups:
    directory = data / target
    if not os.access(directory, os.W_OK | os.X_OK):
        raise SystemExit(f'No write access to {directory}; rerun with sufficient privileges')
    if directory.is_symlink() or not directory.is_dir():
        raise SystemExit(f'Expected existing bind directory: {directory}')
    for name in names:
        src, dst = backup / source / name, directory / name
        if not src.exists() and not src.is_symlink():
            continue
        if src.is_symlink() or (src.is_dir() and any(p.is_symlink() for p in src.rglob('*'))):
            raise SystemExit(f'Refusing symlink source: {src}')
        if dst.exists() or dst.is_symlink():
            raise SystemExit(f'Conflict, nothing copied: {dst}')
        copies.append((src, dst))

def sqlite_summary(path):
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
        if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise SystemExit(f'SQLite integrity check failed: {path}')
        count = db.execute('SELECT count(*) FROM peer').fetchone()[0]
        digest = hashlib.sha256('\n'.join(db.iterdump()).encode()).hexdigest()
        return count, digest

original = sqlite_summary(backup / 'hbbs-root' / 'db_v2.sqlite3')
for src, dst in copies:
    if src.is_dir():
        shutil.copytree(src, dst)
    else:
        shutil.copy2(src, dst)
for name in ('id_ed25519', 'id_ed25519.pub'):
    old = hashlib.sha256((backup / 'hbbs-root' / name).read_bytes()).hexdigest()
    new = hashlib.sha256((data / 'server' / name).read_bytes()).hexdigest()
    if old != new:
        raise SystemExit(f'Identity verification failed: {name}')
    print(f'{name} SHA-256: {new}')
if sqlite_summary(data / 'server' / 'db_v2.sqlite3') != original:
    raise SystemExit('Recovered database does not match the original')
print(f'Verified {original[0]} peer rows; SQLite SHA-256: {original[1]}')
PY
```

Keep the full backup even after copying succeeds. Leave any management JSON files already in `/data` as they are; do not overwrite them with unrelated files from `/root`. For custom layouts, recover your custom config and data paths separately.

#### Step 3: Check the updated Compose file and recreate `hbbs` and `hbbr`

Put the updated `docker-compose.yml` in place, confirm that both services resolve to `working_dir: /data` and `HOME: /data`, and verify that `hbbr` points to `ws://hbbs:21120/v1/control`. Only after key and database checks pass, recreate both services:

```sh
docker compose --profile server config
docker compose --profile server up -d --no-deps --force-recreate hbbs hbbr
docker compose --profile server logs --tail 100 hbbs hbbr
```

> [!WARNING]
> `docker compose config` prints resolved secrets and tokens—check it locally and never paste the output into a public issue.

Before closing your maintenance window, confirm that:
- The active public key still matches your backup.
- All original SQLite peer records are still present.
- Relay `relay-1` appears in the **Services** overview and its settings can be loaded and saved.
- Existing ban rules and custom relay settings are still in place.

If the old containers were already deleted before backup, you can only restore from an earlier backup—a newly generated key pair will not recover the previous server identity.

</details>

**How this works with system updates**: In the current Docker Compose template, the optional `updater` profile inspects running containers through the Docker Engine API instead of hashing Compose files. Only older `1.12.x` three-container setups checksum the full Compose file—replacing the `server` block there can trigger a `CONFIGURATION_DRIFT` error that must be resolved before running one-click updates. Either way, keep existing updater records, job logs, custom overrides, and backups intact; never delete updater state to force an update. See [System Updates & Recovery](system-update.md) for details.

---

## Permissions & Endpoints

All endpoints use standard Console JWT authentication. Super administrators have full access; other roles can be granted these **global** server permissions:

| Permission | Access Granted |
| :--- | :--- |
| `servers.view` | View servers, service status, `hbbr` sessions, and logs |
| `servers.control` | Start, stop, restart, and apply configuration |
| `servers.config` | Read and save configuration |
| `servers.disconnect` | Close an active `hbbr` session |
| `servers.ban` | Read, save, and sync ban rules |

Every other server permission requires `servers.view`. All write actions are logged in Console's audit log with the user, target node, and action—without saving config values or secrets.

| Console Endpoint | Methods |
| :--- | :--- |
| `/api/servers` | `GET` |
| `/api/servers/:node/sessions` | `GET` |
| `/api/servers/:node/sessions/:uuid` | `DELETE` |
| `/api/servers/:node/services/:service/logs?tail=200` | `GET` |
| `/api/servers/:node/services/:service/config` | `GET`, `PUT` |
| `/api/servers/:node/services/:service/:action` | `POST` (`start`, `stop`, `restart`, `apply`) |
| `/api/servers/:node/bans` | `GET`, `PUT` |

### Node Routing & Service Actions

- **Node list**: Combines the primary server (the node ID set in Console Settings) with every relay registered with `hbbs`.
- **Duplicate relay IDs**: If a relay uses the same ID as the primary server, it appears separately as `relay:<id>`, and its logs, settings, restarts, and sessions go to that relay. For older frontends, `hbbr` requests sent to the primary server ID are also routed to that relay.
- **Service actions**: `start` and `stop` are not supported in this deployment mode. `restart` asks the service process to exit cleanly so Docker or its supervisor restarts it, and `apply` only triggers a restart when a setting is waiting for one (`pending_restart`).

> [!IMPORTANT]
> **Frontend upgrade note for the removed Registrations tab**: Upgrade `rustdesk-console-web` before or together with this backend so the retired **Registrations** tab is removed. An older frontend will keep calling the removed `GET /api/servers/:node/peers` endpoint and get `404`. This only affects that old UI tab—your heartbeat device list and `hbbs` peer table continue working normally.

---

## Configuration Behavior

The schema file (`rustdesk-server/management-schema.json`) marks each setting as either `dynamic` or `restart_required`:

- **`dynamic` settings**: Take effect immediately when saved via `PUT /v1/config`.
- **`restart_required` settings**: Saved immediately and applied on the next restart; until then, the config response reports `pending_restart`.
- **Request format**: `PUT config` expects a flat string map such as `{ "values": { "port": "21116", "relay-servers": "host:21117" } }`. Any omitted field falls back to startup flags and environment variables.
- **Masked keys**: Submitting `__REDACTED__` keeps the stored key override (or the deployment key if none is overridden). Clearing the field removes the key. Generating or rotating private keys is not done through Console.
- **Deployment-level settings**: Listen addresses, database settings, and infrastructure credentials belong in `docker-compose.yml` or `.env`, not the runtime settings form. Running `restart` drops active connections on the restarted service.

---

## Devices, Sessions & Bans

### One Device List & Presence Checks

Console's device list is the single source of truth for devices, updated by client API heartbeats (`POST /api/heartbeat`), with online status based on heartbeat timestamps. Server management no longer shows the `hbbs` peer table as a second device list: `hbbs` registrations are temporary, use a separate channel with a 30-second timeout, and can legitimately differ from Console (for example, when a client points to `hbbs` without configuring the API server). Only Console's heartbeat device list supports groups, policies, ownership, and other management features.

Console still cross-checks `hbbs` for extra visibility without changing how online status works:

- **IP lookup**: Fills the previously blank `info.ip` field on device records from matching `hbbs` `GET /v1/peers` entries.
- **Mismatch report**: Global device listings include a `diagnostics` summary covering three cases:
  1. Devices online in `hbbs` with no Console heartbeat;
  2. Devices online in Console that are not registered in `hbbs`;
  3. IDs online in `hbbs` that do not exist in Console at all.
- **Per-device `presence`**: Adds the `hbbs` address, registration age, ban status, and any mismatch code. These fields are informational only—`is_online`, groups, policies, and ownership still come from heartbeats, and disabled Console devices are expected to be absent from `hbbs`.

**Before upgrading**: You can compare device IDs from `GET /api/peers` (Console) against `hbbs` `GET /v1/peers`. Matching lists confirm the removed tab had no extra devices; differences point to clients connecting to `hbbs` without reaching Console, or expired temporary registrations. Do **not** delete records from `hbbs` solely to align the two lists—`hbbs` still relies on its peer table for ID release, bans, and relay routing.

### Live Events & Active Relay Sessions

- **Live stream**: Console subscribes to the `hbbs` `/v1/events` SSE stream (with automatic reconnect backoff) for real-time relay status and session updates, falling back to direct HTTP queries if the stream goes stale. `hbbs` snapshots keep native IDs and base64 device UUID bytes. The `hbbs` peer table also stays active behind the scenes: deleting a device calls `DELETE /v1/peers/:id` to free its ID, and ban rules reject registrations by ID or IP.
- **Relay sessions**: `hbbr` reports paired active sessions with `UUID`, client-reported target IDs, both endpoint addresses, transport type, start time, and total traffic in bytes. This session `UUID` is an internal relay session identifier—not the Console device UUID or numeric heartbeat connection ID. Deleting a session forwards the request to the owning relay and returns `closing`; the row clears once both sides disconnect.

### Ban Rules & Relay Sync

Ban updates take `{ "device_ids": ["123456"], "ips": ["192.0.2.1"] }`:

- **Storage & relay sync**: Console replaces the ban list on `hbbs`, which saves it locally and pushes it to every connected relay (on every update and whenever a relay reconnects). Servers keep their ban rules across restarts, so a temporary Console outage never clears bans.
- **Device ID bans**: Block registrations and requests targeting the banned ID. Keep in mind that the ID in a relay request is reported by the client rather than verified as an authenticated identity.
- **IP bans**: Check both sides of a relay connection, normalize IPv4-mapped addresses, and block `hbbs` requests as well.
- **Active connections**: Existing relay sessions matching a new ban are closed immediately. Direct P2P connections do not go through `hbbr` and still rely on Console's client heartbeat disconnect mechanism.

---

## Read-Only TCP Information

### Network Settings Card

The read-only **Network settings** card appears at the bottom of the **Services** overview and requires `servers.view`:

- **What it reads**: On the primary server, it reads the network settings visible to the Console runtime; relay nodes report their scope as unavailable through the same API. Each value appears next to its label after a colon.
- **Platform output**: Linux shows the current network namespace settings and registered congestion-control algorithms; Windows lists the active network templates one by one. If a policy cannot be read due to missing permissions or platform limits, it displays the exact reason.

### Expanded Frame Diagnostics

Expanded frame diagnostics shows the **entry sender** and **relay sender** for an authorized user's own live remote desktop session, measured from the live sockets rather than system defaults:

- **Entry sender**: The final TCP sender talking directly to the browser (an internal gateway socket behind a reverse proxy is not used as a stand-in).
- **Relay sender**: Reverses the upstream connection tuple and checks `hbbr` session state when it matches an active relay session.
- **Requirements & fallbacks**: Reading socket state requires `ss` in the sender's network namespace. If `ss` is missing, the namespace is unreadable, NAT changes the tuple, or a proxy/platform hides socket details, it shows **Unable to identify** along with the specific reason.
- **No extra privileges**: No extra container, service, host mount, or elevated privilege is needed, and regular web-client users never get server admin access.

Both views include accessible info popups in all five supported languages explaining the observed system, deployment type, scope, failure reasons, and a brief comparison of congestion-control algorithms. Everything here is read-only—it never changes TCP parameters, image quality, or frame-rate limits.

---

## CI Validation

CI across all three repositories runs build, type-check, lint, and regression tests: Console CI tests backend and networking code; Web CI builds the UI and runs server API and permission tests; Server CI checks all build targets, tests the management handlers, and builds the official server image.

Console's `server` profile integration test runs `node --test test/server-profile/compose.integration.mjs` on Node 24 with a Linux Docker engine:

- **What it checks**: Parses the real Compose file in an isolated environment, checks the two-service layout, and starts only `hbbs`/`hbbr` using temporary host directories and random loopback ports. It tests real relay registration, proxied config reads/writes, anonymous request rejection, native UDP public-key registration, SQLite integrity and peer records, ban rule syncing to relays, and preserving keys, configs, and lists after recreating containers.
- **What it does not cover**: It records the pulled image identity and fails fast if Docker or the image is missing. It does not start Console itself, and `HOME` persistence is checked with a test fixture file—it is not a full desktop handshake or end-to-end Console UI test. Before a coordinated release, test the deployed Console together with `hbbs` and `hbbr`.

# System Updates & Recovery

**English** · [简体中文](system-update.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

Administrators can use **Update system** in the web UI to upgrade the Console backend and web frontend together to a matching official stable release pair. Components already on the target version remain unchanged. Interrupted updates can be resumed, and upgrades only start when an administrator explicitly triggers them.

---

## Docker Installations

> [!TIP]
> **Recommended for fresh Linux / macOS hosts**: Run the one-click installer and select `updater` in the interactive wizard. To configure Docker Compose manually (or enable WebUI one-click updates on an existing Compose directory), follow the four steps below.

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
```

**macOS (Docker Desktop)**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

### Step 1: Download Configuration Files

- **Fresh deployment**: Create a working directory on your Linux Docker host, download the official Compose template and `.env.example`, and create `.env`:

  ```bash
  mkdir -p rustdesk-console && cd rustdesk-console
  curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
  curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
  cp .env.example .env
  ```

- **Existing Compose deployment**: Keep your existing `.env` intact — do **not** overwrite it with `.env.example` (otherwise your `JWT_SECRET` and database configuration will be lost). Enter your existing deployment directory, update `docker-compose.yml` if needed, and edit your existing `.env` in Step 2 to add `COMPOSE_PROFILES=updater` (or `server,updater`).

*(If your server cannot reach `raw.githubusercontent.com`, download [`docker-compose.yml`](../docker-compose.yml) and [`.env.example`](../.env.example) directly from this repository into the same directory; for a fresh deployment, rename `.env.example` to `.env`.)*

### Step 2: Generate `JWT_SECRET` and Configure `.env`

Generate a random 64-character hex string for signing login sessions:

```bash
openssl rand -hex 32
```

Edit `.env` and fill in `JWT_SECRET` plus any optional settings you need. Below is a complete working example with WebUI one-click updates (`updater`) enabled:

```dotenv
# Required: paste the random string from `openssl rand -hex 32`
JWT_SECRET=replace-with-output-of-openssl-rand-hex-32

# Enable WebUI one-click updates (remove or comment out this line to update manually instead)
COMPOSE_PROFILES=updater
# To also deploy the bundled hbbs/hbbr RustDesk server, combine both profiles:
# COMPOSE_PROFILES=server,updater

# Optional: switch all three official images (backend, web, updater) to another registry
# Default is docker.io (no trailing slash)
# CONSOLE_IMAGE_REGISTRY=ghcr.io
# CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com

# Optional: number of successful update backups to keep (default: 3; set 0 or unlimited to keep all)
# SYSTEM_UPDATE_BACKUP_RETENTION=3

# Optional: set to true only when using MySQL / MariaDB with WebUI updates (see MySQL section below)
# SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true

# Optional: HTTPS proxy and GitHub API token for `updater` release manifest checks
# HTTPS_PROXY=http://192.168.1.2:7890
# NO_PROXY=localhost,127.0.0.1
# GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx
```

> [!NOTE]
> `.env` contains sensitive credentials such as `JWT_SECRET`, database passwords, and `GITHUB_TOKEN`. Keep it private on the host, do not expose it in public issues or screenshots, and never commit it to Git.

If you leave `COMPOSE_PROFILES` unset, Docker Compose starts only the web UI (`rustdesk-console-web`) and backend (`rustdesk-console`, running as UID/GID `1000`). Version checks and release notes still appear normally in the UI, and you can upgrade manually anytime (see Step 4). Setups started via `docker compose -f <file>`, Synology Container Manager, Portainer, or FnOS all work with `updater` as long as `updater` runs alongside `rustdesk-console` and `rustdesk-console-web`.

### Step 3: Start Containers and Create the Admin Account

Start the containers and verify they are running:

```bash
docker compose up -d
docker compose ps
```

Confirm that `rustdesk-console`, `rustdesk-console-web`, and (when `updater` is enabled) `updater` all show status `Up`.

Make sure port `21114` is open in your server firewall or cloud security group, then open `http://<server-ip>:21114/setup` in your browser to create the initial administrator account. For public internet deployments, place an HTTPS reverse proxy in front of port `21114`.

### Step 4: Upgrade via Web UI (or Manually)

- **One-click upgrade in the Web UI (when `COMPOSE_PROFILES` includes `updater`)**:
  1. Sign in as an administrator and open **Update system** in the Console UI.
  2. Review the new stable version and release notes shown on the page.
  3. Click to start the update and wait for Console to back up data, run database migrations, switch containers, and verify health automatically.
- **Manual upgrade (when `updater` is not enabled)**:
  ```bash
  docker compose pull
  docker compose up -d
  ```
  *(Or update the images through Portainer, GitOps, or your usual deployment tool.)*

### How One-Click Updates Work

1. **Low-privilege API container**: `rustdesk-console` runs as UID/GID `1000`, never mounts `/var/run/docker.sock`, never mounts `updater-state`, and never receives `GITHUB_TOKEN`. It only mounts the read-only `updater-ipc` and `updater-maintenance` volumes and forwards authenticated admin update requests to `updater` over `/run/rustdesk-console-updater/control.sock`.
2. **Dedicated `updater` service & temporary update container**: The `updater` container (`--system-update-mode=docker-daemon`) initializes root-only `/var/lib/rustdesk-console-updater/state` (`0700`, backed by `updater-state`), `/var/lib/rustdesk-console-maintenance/maintenance.json`, and `/run/rustdesk-console-updater/control.sock` (`0660`, GID `1000`). When an administrator confirms an update, `updater` launches a temporary update container (`rustdesk-console-update-<jobId>`) via `/var/run/docker.sock`, inheriting the live `/data`, `updater-state`, `updater-ipc`, `updater-maintenance`, and Docker socket mounts.
3. **Official registries & digest verification**: Docker Hub (`databk/...`), GitHub Container Registry (`ghcr.io/databk/...`), and Alibaba Cloud ACR (`crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com/databk/...`) are supported automatically. Images are pulled by verified SHA-256 digest from each running container's official registry (`rustdesk-console` and `updater` must share the same official repository). Offline (air-gapped) hosts and private registries require manual updates.
4. **Safe cutover & automatic rollback**: During the switch, the temporary update container:
   - Stops `web` and `backend`, then backs up SQLite (via the built-in SQLite online backup API) or MySQL plus application files in `DATA_DIR` (leaving co-deployed `hbbs`/`hbbr` directories `data/server`, `data/server-relay`, and `data/management` untouched);
   - Sets `RestartPolicy: no` on the kept old containers (`<name>-previous-<planPrefix>`) so a Docker or host reboot cannot bring back old `restart: always` instances alongside the new version;
   - Creates the replacement containers from the verified SHA-256 image digest while preserving your custom overrides (environment variables, fixed port mappings, mounts, Compose labels, and networks) and picking up new image defaults;
   - Checks live health, static assets, and updater IPC, updates `updater` itself when needed, updates the local `:latest` tags once the upgrade is confirmed, and removes the temporary update container—or rolls back containers, original restart policies, `:latest` tags, and data if anything fails.

### Volumes & Paths

Using Docker named volumes avoids Linux's Unix socket path-length limit in the default template (older host-path mounts or custom host socket paths are still subject to that limit).

| Path / Volume | Purpose |
| :--- | :--- |
| `data/` | SQLite database and application files, owned by UID/GID `1000` |
| `updater-state` (`/var/lib/rustdesk-console-updater`) | Root-only (`0700`) update plans, job logs, and recovery backups (`updater` only) |
| `updater-ipc` (`/run/rustdesk-console-updater`) | Dedicated Unix socket (`0660`, GID `1000`), mounted read-only by the API |
| `updater-maintenance` (`/var/lib/rustdesk-console-maintenance`) | Persistent maintenance mode file (`maintenance.json`), mounted read-only by the API |

> [!WARNING]
> **Keep the Compose project name unchanged.** Named volumes (`updater-state`, `updater-ipc`, `updater-maintenance`) are tied to the Compose project name under Docker's data root (usually `/var/lib/docker/volumes/`). Running `docker compose down -v`, renaming the project folder, or changing `-p <project>` deletes or detaches `updater-state` (including job logs and recovery backups). Never run `down -v` while an update or recovery is unfinished.

### Security Notes & Backup Retention

- **Docker socket isolation**: With the `updater` profile disabled, no container mounts `/var/run/docker.sock`. When enabled, only `updater` and the temporary update container mount `/var/run/docker.sock`—isolating it from the internet-facing API container reduces container-escape exposure. **Note that mounting `/var/run/docker.sock` still grants host container management privileges even without `privileged: true`**, and `updater` acts on requests arriving over `updater-ipc`. Protect `.env`, host mount directories, and administrator accounts accordingly, or leave `updater` disabled and upgrade manually where Docker socket mounts are restricted.
- **Automatic backup cleanup**: On new `updater`-profile setups, completed update backups are pruned automatically to keep the most recent `SYSTEM_UPDATE_BACKUP_RETENTION` successful backups (default `3`; set `0` or `unlimited` to keep all). Legacy `1.12.x` Compose setups keep unlimited (`0`) backups unless `SYSTEM_UPDATE_BACKUP_RETENTION` is set. Active jobs and backups from `recovery_required`, `failed`, or `rolled_back` jobs are never pruned automatically.

### Preflight Checks, Proxies & Switching Registries

Because the `updater` profile works directly with live Docker containers and intentionally does not edit external `docker-compose.yml` files or management tools like Portainer and Synology Container Manager, every one-click update runs strict preflight checks before touching running containers.

<details>
<summary>Full preflight checklist, Docker Engine API requirements &amp; proxy / registry settings</summary>

- **Tag tracking & single-stack rule**: `rustdesk-console`, `rustdesk-console-web`, and `updater` must track `:latest` and be the only deployment using that official repository on the Docker host, and `rustdesk-console` and `updater` must use the same official registry. Deployments pinned to an explicit version tag or digest (such as `:1.12.2` or `@sha256:...`) without an updater-managed override file, or multiple Console stacks sharing the same official `:latest` repo on one host, are blocked in preflight because the updater cannot edit external config files. Updating the local `:latest` tag on completion prevents accidental downgrades **only when future container recreation reuses the local image cache**; manual pulls (`docker compose pull`, `--pull always`, Compose `pull_policy` rules, or image pruning), host moves, and GitOps / Portainer redeploys fall outside that guarantee and should update the external config directly.
- **Mount isolation & storage layout**: `rustdesk-console` must set `SYSTEM_UPDATE_MAINTENANCE_FILE` and mount the exact same `updater-maintenance` and `updater-ipc` sources as `updater`, both **read-only** (`:ro`). Neither `rustdesk-console` nor `rustdesk-console-web` may mount `updater-state` (or any overlapping path/subpath) or `/var/run/docker.sock`. Extra nested mounts inside `DATA_DIR` (such as mounting a single database file or subfolder separately under `/data`) are blocked in preflight so backup and rollback always cover the exact live data folder.
- **Fixed host ports**: Published host ports must be fixed; random or dynamic ports (`-P` or `HostPort: ""`) are blocked in preflight so recreating containers cannot silently change exposed ports.
- **No `AutoRemove`**: Containers managed by the deployment must not use `AutoRemove` (`--rm`); both preflight and pre-stop checks block `AutoRemove` containers before stopping any service.
- **Standalone Linux Docker Engine**: Requires standalone Linux Docker Engine / Docker Compose with API `1.41+`, negotiated automatically via `/version` up to the tested `1.52` version or the daemon's `MinAPIVersion`. Some container features need newer API versions—per-endpoint static MAC needs `1.44+`, `VolumeOptions.Subpath` needs `1.45+`, and endpoint `GwPriority` needs `1.48+`. Docker Swarm, Kubernetes, Nomad, and cross-container references (`network_mode`, `ipc`, `pid` set to `container:...`, or `volumes_from`) pointing to replaced Console containers are blocked in preflight.
- **Outbound proxies & switching registries**:
  - Set `HTTPS_PROXY` (and optionally `NO_PROXY`) in `.env`; `docker-compose.yml` passes them to `updater` and the temporary update container. `HTTP_PROXY` and `ALL_PROXY` are stripped when the updater starts so release checks use the HTTPS proxy while internal HTTP health checks stay direct.
  - Set `CONSOLE_IMAGE_REGISTRY` in `.env` (default `docker.io`, no trailing slash) to switch all three images (`rustdesk-console`, `rustdesk-console-web`, `updater`) together between Docker Hub, GHCR, and Alibaba Cloud ACR.

</details>

### Existing 3-container Compose installations (`1.12.x`)

Existing setups running the older 3-container `docker-compose.yml` (`rustdesk-console`, `rustdesk-console-web`, and `updater` with `CONSOLE_INSTALL_DIR` and `docker-compose.override.yml`) do **not** need immediate edits. The handover keeps any in-progress `1.12.x` upgrade running smoothly (upgrades still involve a brief planned downtime):

- **Compatibility handover**: An upgrade started on `1.12.x` finishes using the original `1.12.x` worker while the new `updater` container handles compatibility on `control.sock`.
- **Continued override sync**: Once the upgrade finishes, `updater` switches over to the unified Docker Engine daemon and keeps `docker-compose.override.yml` in sync (and rolls it back on failure) so future `docker compose up -d` runs do not downgrade.
- **Interrupted job protection**: If a `1.12.x` job is interrupted (`running` or `recovery_required`) before handover completes, `updater` stays in read-only standby, tries restarting a stopped legacy worker up to three times, and prints exact recovery commands using the original `1.12.x` image if manual recovery is needed.

<details>
<summary>Optional: Step-by-step migration from the older <code>1.12.x</code> layout to the current <code>docker-compose.yml</code></summary>

When switching to the current `docker-compose.yml` (either the default 2-container manual setup or the `updater` profile without `CONSOLE_INSTALL_DIR` / `docker-compose.override.yml`), **keep the exact currently running image versions and registry unchanged during migration**—do not accidentally jump from GHCR/ACR digests to a stale local Docker Hub `:latest` image.

1. Finish or recover any running or failed job in the older 3-container layout (keep its job log and backups until recovery finishes) and make sure maintenance mode is off.
2. Record the current container IDs, image references, and exact image IDs:
   ```bash
   BACKEND_ID="$(docker compose ps -q rustdesk-console)"
   WEB_ID="$(docker compose ps -q rustdesk-console-web)"
   test -n "$BACKEND_ID" && test -n "$WEB_ID"
   docker inspect -f '{{.Name}} {{.Config.Image}} -> {{.Image}}' \
     "$BACKEND_ID" "$WEB_ID"
   ```
3. Replace `docker-compose.yml` with the current template, remove `docker-compose.override.yml`, and remove `CONSOLE_INSTALL_DIR` from `.env`, keeping the exact running images:
   - **To keep WebUI one-click updates (`updater` profile)**: Set `COMPOSE_PROFILES=updater` (or `COMPOSE_PROFILES=server,updater` if using `hbbs`/`hbbr`) in `.env`, tag each running image ID onto `:latest` of its **same** official repository (for example, `ghcr.io/databk/...:latest` if `docker-compose.override.yml` used GHCR), and use those `<same-repo>:latest` references on `rustdesk-console`, `rustdesk-console-web`, and `updater` in `docker-compose.yml`:
     ```bash
     docker tag "$(docker inspect -f '{{.Image}}' "$BACKEND_ID")" <same-backend-repo>:latest
     docker tag "$(docker inspect -f '{{.Image}}' "$WEB_ID")" <same-web-repo>:latest
     ```
   - **To switch to the default 2-container layout (manual updates)**: Leave `updater` out of `COMPOSE_PROFILES`, copy the exact `<repo>@sha256:...` digests from `docker-compose.override.yml` (or your chosen tags) into `docker-compose.yml`, and stop and remove the old `updater` container explicitly (Compose does not treat profiled services as orphans):
     ```bash
     docker compose --profile updater rm -sf updater
     ```
4. Recreate containers with `--pull never` so Docker Compose cannot fetch or fall back to another version or cached tag:
   ```bash
   docker compose up -d --pull never --remove-orphans
   ```
5. Check the new container IDs and confirm the running image IDs match Step 2:
   ```bash
   NEW_BACKEND_ID="$(docker compose ps -q rustdesk-console)"
   NEW_WEB_ID="$(docker compose ps -q rustdesk-console-web)"
   docker inspect -f '{{.Name}} {{.Image}}' "$NEW_BACKEND_ID" "$NEW_WEB_ID"
   ```

</details>

---

## Standard Linux installation

For a fresh Linux host running `systemd` (without Docker), you can install with the one-click script or download and verify the release archive manually.

### Method A: One-Click Installer (Recommended)

Run the command below to start Linux `systemd` installation directly (or omit `-s -- --mode systemd` to pick it interactively):

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh -s -- --mode systemd
```

### Method B: Manual Download, Verification & Installation

**Step 1: Check your host CPU architecture and C library**

```bash
uname -m && ldd --version
```

Pick the matching backend archive from [GitHub Releases](https://github.com/databk/rustdesk-console/releases):

| `uname -m` | `ldd --version` | Archive Filename |
| :--- | :--- | :--- |
| `x86_64` | GNU libc (Debian, Ubuntu, RHEL, etc.) | `rustdesk-console-linux-x64.tar.gz` |
| `aarch64` | GNU libc | `rustdesk-console-linux-arm64.tar.gz` |
| `x86_64` | musl (e.g. Alpine) | `rustdesk-console-linux-x64-musl.tar.gz` |
| `aarch64` | musl | `rustdesk-console-linux-arm64-musl.tar.gz` |

**Step 2: Download the archive and verify its SHA-256 checksum**

Each official release publishes `update-manifest.json` with the SHA-256 digest of every Linux archive (and GitHub Releases also displays each asset's digest):

```bash
TAG="1.15.0"   # Replace with the target stable release tag from GitHub Releases
ARCHIVE="rustdesk-console-linux-x64.tar.gz"

curl -fsSLO "https://github.com/databk/rustdesk-console/releases/download/${TAG}/${ARCHIVE}"
curl -fsSLO "https://github.com/databk/rustdesk-console/releases/download/${TAG}/update-manifest.json"

# Extract the official SHA-256 from update-manifest.json and verify with sha256sum
EXPECTED_SHA="$(python3 -c 'import json,sys; d=json.load(open("update-manifest.json")); print(next(a["sha256"] for a in d["artifacts"] if a["name"]==sys.argv[1]))' "${ARCHIVE}")"
printf '%s  %s\n' "${EXPECTED_SHA}" "${ARCHIVE}" | sha256sum -c -
```

**Step 3: Unpack the archive and run `install-linux.sh`**

Unpack the verified archive first, then choose **one** of the two installation modes below (`install-linux.sh` refuses to overwrite an existing installation):

```bash
mkdir -p rustdesk-console-bundle
tar -xzf "${ARCHIVE}" -C rustdesk-console-bundle
cd rustdesk-console-bundle
```

- **Option A — Default installation** (latest compatible backend + web with SQLite):

  ```bash
  sudo ./deployment/install-linux.sh
  ```

- **Option B — Custom configuration or pinned versions** (e.g., MySQL/MariaDB or custom `JWT_SECRET`): create an initial `KEY=value` config file readable only by `root` (for example `./my-init.env`) first, then run with `--config` / version flags:

```dotenv
# Optional: if omitted, install-linux.sh generates a random JWT_SECRET automatically
JWT_SECRET=replace-with-output-of-openssl-rand-hex-32

# Optional: use MySQL / MariaDB instead of SQLite
# DB_TYPE=mysql
# DB_HOST=127.0.0.1
# DB_PORT=3306
# DB_USERNAME=rustdesk_console
# DB_PASSWORD=replace-with-strong-password
# DB_DATABASE=rustdesk_console
# SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true
```

Then pass `--backend-tag`, `--web-tag`, and `--config`:

```bash
sudo ./deployment/install-linux.sh \
  --backend-tag 1.15.0 \
  --web-tag 1.9.0 \
  --config ./my-init.env
```

Chosen releases must be stable, complete, and compatible with each other.

**Step 4: Verify services and create the admin account**

```bash
sudo systemctl status rustdesk-console-backend rustdesk-console-web rustdesk-console-updater
```

Confirm all three units are `active (running)`, open port `21114` in your firewall, and visit `http://<server-ip>:21114/setup` to create the initial administrator account.

### Host Requirements & Installed Services

- **Fresh systemd host**: The installer installs Python, SQLite, MySQL/MariaDB clients, and `flock` via `apt-get`, `dnf`, or `apk`; verifies both release archives; creates the dedicated `rustdesk-console` user; and sets up all systemd units. If existing data, config, unit files, or release links are already present, the installer refuses to run instead of taking over an old or unrelated setup.
- **First-time setup & config**: Create the initial administrator at `http://<server-ip>:21114/setup`. Configuration lives in `/etc/rustdesk-console/backend.env` (readable and writable only by `root`).
- **Installed systemd units**: `rustdesk-console-backend.service`, `rustdesk-console-web.service`, `rustdesk-console-updater.service`, and `rustdesk-console-update-job@.service`. App services run as `rustdesk-console`; once maintenance mode allows startup, the backend runs official database migrations before serving traffic. The updater and update-job units hold deployment privileges, and each update job runs the previous complete backend release through its own dedicated per-job link, independent of `current-updater`.
- **Startup checks & manual platforms**: Before finishing, the installer checks the backend, web frontend, proxied API, and updater IPC. If config files (including the MySQL credential file when used) are changed externally, their checksums block one-click updates; config contents are never returned over the API. Direct binary/source runs and Windows/macOS installations use manual updates—see [Database Migrations](database-migrations.md) for CLI migration commands.

| Path | Purpose |
| :--- | :--- |
| `/opt/rustdesk-console/releases/{backend,web}/VERSION` | Versioned release directories |
| `/opt/rustdesk-console/current-{backend,web,updater}` | Symlinks to the active versions |
| `/etc/rustdesk-console/` | Config files (`backend.env`, root-only) and installation record |
| `/var/lib/rustdesk-console/` | Application data |
| `/var/lib/rustdesk-console-updater/` | Private job logs, backups, and per-job release links |
| `/var/lib/rustdesk-console-maintenance/` | Persistent maintenance mode directory |
| `/run/rustdesk-console-updater/` | Dedicated updater socket |

---

## Data Protection & Recovery

### Database Backups & MySQL Privileges

- **SQLite**: Takes a consistent backup including committed WAL data and related application files.
- **MySQL / MariaDB**: Takes a logical dump of the application schema plus application files. Configure `DB_TYPE`, `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, and `DB_DATABASE`, and confirm the schema is dedicated to Console with `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`.
- **Permissions & safety checks**: The MySQL user needs `PROCESS` visibility globally and backup/restore/inspection privileges on its own schema—not global `CREATE DATABASE` or `SUPER`. Only Console's InnoDB base-table schema is accepted. Active external writers, unsupported objects, missing permissions, mismatched client tools, or low disk space stop the update before changes begin. Passwords are passed through temporary private option files rather than CLI flags. Backups contain live application data and must stay private.

Run the following SQL as a MySQL/MariaDB administrator to create the dedicated database and grant the exact privileges required for one-click backup and restore (replace `'%'` with `'127.0.0.1'` or your Docker subnet if needed):

```sql
CREATE DATABASE IF NOT EXISTS `rustdesk_console`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER 'rustdesk_console'@'%' IDENTIFIED BY 'replace-with-strong-password';

GRANT PROCESS ON *.* TO 'rustdesk_console'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX,
      LOCK TABLES, REFERENCES, SHOW VIEW, TRIGGER, EVENT, EXECUTE, ALTER ROUTINE
  ON `rustdesk_console`.* TO 'rustdesk_console'@'%';

FLUSH PRIVILEGES;
```

Then configure the matching values in `.env` (or in `--config ./my-init.env` for systemd installs):

```dotenv
# Use mysql for MySQL 8.0+, or mariadb for MariaDB 10.11+ / 11.x
DB_TYPE=mysql
# Use 127.0.0.1 for local systemd installs; for Docker Compose, use the database service name or a host address reachable from the backend container
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=rustdesk_console
DB_PASSWORD=replace-with-strong-password
DB_DATABASE=rustdesk_console
SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true
```

### Maintenance Mode & Rollback Point

1. **Before downtime**: Target releases are downloaded and verified while the app is still online.
2. **Stop & back up**: Maintenance mode blocks public requests and background writes; old services finish in-flight work and stop before backups start.
3. **Cutover under maintenance mode**: Database migrations and startup checks for the new version run while maintenance mode is still active.
4. **Point of no return**: If switching fails before the commit point, the updater restores the previous version and matching backup. Once `commit_decided` or `restore_decided` is recorded, recovery never replays an older snapshot over newly accepted writes.

### Manual Recovery (`recovery_required`)

If the updater cannot prove a rollback or recovery is safe, it stops in `recovery_required` with maintenance mode still turned on.

- **Linux systemd**:
  ```bash
  sudo rustdesk-console-recover JOB_UUID
  ```

- **Docker (`updater` profile)**: Check your Compose volume names (`docker volume ls`) and run the recorded verified SHA-256 backend image digest with all required mounts and environment variables (quote paths containing spaces):
  ```bash
  docker run --rm \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$(pwd)/data:/data" \
    -v '<project>_updater-state:/var/lib/rustdesk-console-updater' \
    -v '<project>_updater-ipc:/run/rustdesk-console-updater' \
    -v '<project>_updater-maintenance:/var/lib/rustdesk-console-maintenance' \
    -e SYSTEM_UPDATE_STATE_DIR=/var/lib/rustdesk-console-updater/state \
    -e SYSTEM_UPDATE_IPC_DIR=/run/rustdesk-console-updater \
    -e SYSTEM_UPDATE_MAINTENANCE_FILE=/var/lib/rustdesk-console-maintenance/maintenance.json \
    -e DATA_DIR=/data \
    '<recorded-backend-image-digest>' \
    --system-update-mode=recover --job-id='<JOB_UUID>'
  ```

- **Older `1.12.x` Docker setups**: If the interrupted job was started by a `1.12.x` Compose updater, recover with the **original `1.12.x` backend/worker image** and pass `SYSTEM_UPDATE_INSTALLATION` (not `SYSTEM_UPDATE_STATE_DIR`):
  ```bash
  docker run --rm \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "${CONSOLE_INSTALL_DIR}:${CONSOLE_INSTALL_DIR}" \
    -e "SYSTEM_UPDATE_INSTALLATION=${CONSOLE_INSTALL_DIR}/updater-state/installation.json" \
    '<original-1.12-image-digest>' \
    --system-update-mode=recover --job-id='<JOB_UUID>'
  ```

- **Custom Docker socket path**: If Docker listens on a custom socket path instead of `/var/run/docker.sock`, mount that socket at its container path and add `-e "DOCKER_SOCKET=<in-container-socket-path>"`.

> [!CAUTION]
> If automatic recovery refuses to continue, read the private job log and inspect the retained backup. **Never** start a new update job, delete lock files, clear maintenance mode by hand, or overwrite data folders to hide an unfinished recovery.

---

## Storage & Release Requirements

- **Disk space checks**: The installer checks block-rounded staging and final copy sizes per filesystem with `64 MiB` of headroom. Native update prep validates every archive path, rejects symlinks, and verifies unpacked size before extraction with `16 MiB` of headroom. Backup and restore space depends on your database and file sizes; any later I/O error goes through the standard recovery path (estimates do not reserve disk space).
- **Backup retention**:
  - **Linux systemd**: Installed releases, backups, and unresolved recovery files are kept indefinitely without automatic cleanup.
  - **Docker (`updater` profile)**: Successful (`succeeded`) job backups beyond `SYSTEM_UPDATE_BACKUP_RETENTION` (default `3`) are removed automatically; older `1.12.x` setups keep all backups unless configured otherwise. Active jobs and unresolved recovery files (`recovery_required`, `failed`, `rolled_back`) are never deleted automatically. Remove retained files manually only after confirming no active or unresolved job needs them.
- **Release manifests & version matching**: Maintainers supply a tested `peer_version_range` on release. Docker images and native archives share the exact same version and source commit, and `update-manifest.json` is published only after all build artifacts are verified. Both backend and web manifests must declare mutual compatibility and matching update/maintenance protocols—a release tag on its own never unlocks an update.
- **Packaging & release testing**: Full release packages include build info, native modules, and templates. Linux glibc SEA builds target the Node 24 Debian Bookworm baseline, rebuild `sqlite3` there, and verify native module loading. Because the installer rejects symlinks inside archives, packaging turns internal symlinks into regular files. Release validation tests real Docker and Linux upgrades on both SQLite and MySQL, covering failure recovery, temporary container replacement, reboots, and writes after the commit point; unit tests or local test fixtures are not a substitute for testing real release artifacts.

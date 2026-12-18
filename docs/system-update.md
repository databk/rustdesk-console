# Managed system updates

Administrators use **Update system** to update the backend and web to one
compatible official stable release pair. Components already at their target
version remain unchanged. The updater resumes interrupted jobs and never
initiates an upgrade without an administrator request.

## Docker installations

Before starting the deployment, restrict access to port `21114` (for example to
localhost or a trusted LAN) until first-run setup at `/setup` is complete;
anyone who can reach `/setup` first can create the administrator account. Open
access only after setup is complete. Place `docker-compose.yml` and a protected
`.env` in a directory on the Linux Docker host, set a unique `JWT_SECRET`, and
run `docker compose up -d`. Open `http://<host>:21114/setup` to create the
administrator account.

By default, this starts only two containers (`rustdesk-console` and
`rustdesk-console-web`) with **no `/var/run/docker.sock` mount** and no
`updater` container. `rustdesk-console` runs as UID/GID `1000`, displays version
checks and release notes normally, and is updated manually with
`docker compose pull && docker compose up -d` (or your external orchestrator /
GitOps workflow).

### Enabling WebUI one-click updates (`updater` profile)

To enable coordinated WebUI one-click updates, enable the optional dedicated
`updater` service in `.env`:

```dotenv
COMPOSE_PROFILES=updater
# Or combine with the optional hbbs/hbbr server profile:
# COMPOSE_PROFILES=server,updater
```

Then run `docker compose up -d` (or `docker compose --profile updater up -d`).
Projects started with `docker compose -f <file>`, Synology Container Manager,
Portainer, or FnOS work when the dedicated `updater` container runs alongside
`rustdesk-console` and `rustdesk-console-web`.

When the `updater` profile is enabled:

1. `rustdesk-console` runs as UID/GID `1000`, never mounts
   `/var/run/docker.sock`, never mounts `updater-state`, and never receives
   `GITHUB_TOKEN`. It mounts only the read-only `updater-ipc` and
   `updater-maintenance` volumes and forwards authenticated administrator update
   requests to `updater` over `/run/rustdesk-console-updater/control.sock`.
2. The dedicated `updater` container (`--system-update-mode=docker-daemon`)
   initializes root-only `/var/lib/rustdesk-console-updater/state` (`0700`,
   backed by the `updater-state` Docker volume),
   `/var/lib/rustdesk-console-maintenance/maintenance.json`, and
   `/run/rustdesk-console-updater/control.sock` (`0660`, GID `1000`). When an
   administrator confirms an update, `updater` spawns a short-lived helper
   container (`rustdesk-console-update-<jobId>`) via `/var/run/docker.sock`,
   inheriting the live `/data`, `updater-state`, `updater-ipc`,
   `updater-maintenance`, and Docker socket mounts.
3. Official images on Docker Hub (`databk/...`), GitHub Container Registry
   (`ghcr.io/databk/...`), and Alibaba Cloud ACR
   (`crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com/databk/...`)
   are supported automatically, pulling by verified SHA-256 digest from the
   official registry used by each running container (`rustdesk-console` and
   `updater` must use the same official repository). Air-gapped hosts and
   private registries are outside online update support and must use manual
   updates.
4. During switching, the helper stops `web` and `backend`, backs up SQLite (via
   the bundled SQLite online backup API) or MySQL plus business files in
   `DATA_DIR` (leaving co-deployed `hbbs`/`hbbr` `data/server`,
   `data/server-relay`, and `data/management` untouched), disables automatic
   restart (`RestartPolicy: no`)
   on retained `<name>-previous-<planPrefix>` containers so a daemon or host
   reboot cannot revive `restart: always` instances alongside the new release,
   creates replacement containers directly from the verified immutable repo
   digest while preserving identified user differences and adopting new image
   defaults (environment overrides, fixed port bindings, mounts, Compose labels,
   and networks), verifies live health, static assets, and updater IPC, updates
   `updater` itself when needed, synchronizes local `:latest` tags on commit,
   and cleans up finished helper containers on completion (or rolls back
   containers, original restart policies, `:latest` tags, and data on failure).

Because the `updater` profile manages live container runtime state and
intentionally does not mount or rewrite external declarative Compose files or
orchestrator databases (such as Portainer or Synology Container Manager),
managed updates enforce the following preflight requirements:

- `rustdesk-console`, `rustdesk-console-web`, and `updater` must track `:latest`
  as the sole deployment using that official repository on the Docker host, and
  `rustdesk-console` and `updater` must use the same official registry.
  Deployments that pin explicit version tags or digests (for example, `:1.12.2`
  or `@sha256:...`) without a managed Compose override file, or multiple Console
  stacks sharing the same official `:latest` repository on one host, are blocked
  in preflight because the updater cannot update external declarative version
  definitions. On commit, updating local `:latest` tags prevents version
  regression **only when subsequent container recreation reuses the synchronized
  local image cache**; external pulls (such as `docker compose pull`,
  `--pull always`, Compose `pull_policy` rules, or image pruning), host
  migration, and GitOps / orchestrator redeploys are outside that cache
  guarantee and should update the declarative configuration directly.
- `rustdesk-console` must set `SYSTEM_UPDATE_MAINTENANCE_FILE` and mount the
  exact same `updater-maintenance` and `updater-ipc` storage sources as
  `updater`, both **read-only** (`:ro`). Neither `rustdesk-console` nor
  `rustdesk-console-web` may mount `updater-state` (or any path/subpath
  overlapping it) or `/var/run/docker.sock`. Additional nested mounts inside
  `DATA_DIR` (such as bind-mounting a database file or subdirectory separately
  under `/data`) are blocked in preflight so backup and rollback always operate
  on the exact live business storage.
- Published host ports must be fixed (ephemeral/dynamic published ports such as
  `-P` or `HostPort: ""` are blocked in preflight so container recreation cannot
  silently change exposed host ports).
- Managed containers must not use `AutoRemove` (`--rm`); both preflight and
  pre-shutdown checks block `AutoRemove` containers before stopping any service.
- Standalone Linux Docker Engine (baseline API `1.41+`, negotiated
  automatically via `/version` up to the tested `1.52` contract or the daemon's
  `MinAPIVersion`; specific features depend on the daemon API level — for
  example, per-endpoint static MAC requires `1.44+`, `VolumeOptions.Subpath`
  requires `1.45+`, and endpoint `GwPriority` requires `1.48+`) / Docker Compose
  is required. Docker Swarm, Kubernetes, Nomad, and cross-container references
  (`network_mode`, `ipc`, `pid` set to `container:...`, or `volumes_from`)
  targeting replaced managed containers are blocked in preflight.
- Outbound proxy users can configure `HTTPS_PROXY` (and optionally `NO_PROXY`)
  directly in `.env`; `docker-compose.yml` forwards them to `updater` (and its
  temporary helper worker), while `HTTP_PROXY` and `ALL_PROXY` are stripped by
  the updater bootstrap so release manifest requests only use HTTPS proxies and
  internal HTTP health checks stay direct. To switch all three Console images
  (`rustdesk-console`, `rustdesk-console-web`, `updater`) together between
  Docker Hub, GHCR, and Alibaba Cloud ACR, set `CONSOLE_IMAGE_REGISTRY` in
  `.env` (default `docker.io`, no trailing slash).

Using Docker named volumes (`updater-state`, `updater-ipc`,
`updater-maintenance`) avoids host long-path issues for the Unix control socket
in the default template; Linux's Unix domain socket path length limit still
applies when legacy bind layouts or custom host socket paths are used.

> [!WARNING]
> Named volumes (`updater-state`, `updater-ipc`, `updater-maintenance`) are
> scoped to the Compose project name and stored under Docker's data root
> (typically `/var/lib/docker/volumes/`). Running `docker compose down -v`,
> renaming the Compose project directory, or changing `-p <project>` will delete
> or detach `updater-state` (including job journals and recovery backups). Keep
> the project name stable and never run `down -v` while an update or recovery is
> incomplete.

| Path / Volume                                                 | Purpose                                                                     |
| ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `data/`                                                       | SQLite and business files, owned by application UID/GID 1000                |
| `updater-state` (`/var/lib/rustdesk-console-updater`)         | Root-only (`0700`) plans, jobs, and retained recovery backups (`updater` only) |
| `updater-ipc` (`/run/rustdesk-console-updater`)               | Restricted Unix socket (`0660`, GID `1000`), mounted read-only by the API   |
| `updater-maintenance` (`/var/lib/rustdesk-console-maintenance`) | Persistent maintenance fence (`maintenance.json`), mounted read-only by the API |

Only the optional `updater` container and short-lived update helper containers
mount `/var/run/docker.sock`. Keeping the socket out of the internet-facing API
container reduces direct container-escape exposure, **but mounting
`/var/run/docker.sock` still grants host container management privileges even
without `privileged: true`**, and `updater` acts on update requests received
over `updater-ipc`. Protect `.env`, host mounts, and administrator accounts
accordingly, or leave the `updater` profile disabled in environments that
restrict Docker socket access and perform manual updates instead.

Completed Docker update backups on new `updater`-profile installations are
pruned automatically to retain the most recent `SYSTEM_UPDATE_BACKUP_RETENTION`
successful backups (default `3`; set `0` or `unlimited` to disable automatic
pruning). Legacy `1.12.x` Compose layouts preserve their original unlimited
(`0`) behavior unless `SYSTEM_UPDATE_BACKUP_RETENTION` is explicitly set. Active
jobs and backups belonging to `recovery_required`, `failed`, or `rolled_back`
jobs are never pruned automatically.

### Existing 3-container Compose installations (`1.12.x`)

Existing deployments using the older 3-container `docker-compose.yml`
(`rustdesk-console`, `rustdesk-console-web`, and `updater` with
`CONSOLE_INSTALL_DIR` and `docker-compose.override.yml`) do **not** need to edit
their Compose configuration, and in-flight `1.12.x` job supervision is not
interrupted during handover (upgrades still incur planned application downtime):

- Upgrading from `1.12.x` completes with the original `1.12.x` worker while the
  new `updater` container provides handover compatibility on `control.sock`.
- Once the legacy upgrade reaches a terminal state, `updater` hands over to the
  unified Docker Engine updater daemon and continues managing future one-click
  updates for `rustdesk-console`, `rustdesk-console-web`, and `updater`, while
  keeping `docker-compose.override.yml` synchronized (and rolled back on
  failure) so subsequent `docker compose up -d` invocations do not downgrade.
- If a legacy `1.12.x` job is interrupted (including `running` or
  `recovery_required` states) before handover completes, the `updater` container
  stays in read-only standby, retries restarting a stopped legacy worker up to
  three times, and surfaces concrete recovery commands if manual intervention is
  required using the original `1.12.x` release image before handing over.
- If you later want to migrate to the new `docker-compose.yml` (default
  2-container manual mode or the zero-config `updater` profile without
  `CONSOLE_INSTALL_DIR` / `docker-compose.override.yml`), **keep the exact
  running image version and registry unchanged during layout migration** (do not
  switch from GHCR/ACR digests to a potentially stale local Docker Hub `:latest`
  cache):
  1. First finish or recover any active or failed job in the legacy 3-container
     layout (retaining its journal and backups until recovery completes) and
     confirm maintenance is clear.
  2. Capture the current Compose container IDs and record their image references
     and exact image IDs:
     ```bash
     BACKEND_ID="$(docker compose ps -q rustdesk-console)"
     WEB_ID="$(docker compose ps -q rustdesk-console-web)"
     test -n "$BACKEND_ID" && test -n "$WEB_ID"
     docker inspect -f '{{.Name}} {{.Config.Image}} -> {{.Image}}' \
       "$BACKEND_ID" "$WEB_ID"
     ```
  3. Replace `docker-compose.yml` with the current template, remove
     `docker-compose.override.yml`, and remove `CONSOLE_INSTALL_DIR` from
     `.env`, preserving the exact currently running images:
     - **To keep WebUI one-click updates (`updater` profile)**: set
       `COMPOSE_PROFILES=updater` (or `COMPOSE_PROFILES=server,updater` if using
       `hbbs`/`hbbr`) in `.env`, tag each currently running image ID onto
       `:latest` of its **same** official repository (for example,
       `ghcr.io/databk/...:latest` if `docker-compose.override.yml` ran GHCR),
       and set those exact `<same-repo>:latest` references on
       `rustdesk-console`, `rustdesk-console-web`, and `updater` in
       `docker-compose.yml`:
       ```bash
       docker tag "$(docker inspect -f '{{.Image}}' "$BACKEND_ID")" <same-backend-repo>:latest
       docker tag "$(docker inspect -f '{{.Image}}' "$WEB_ID")" <same-web-repo>:latest
       ```
     - **To switch to the default 2-container layout without Docker socket
       (manual updates)**: leave `updater` out of `COMPOSE_PROFILES`, copy
       the exact `<repo>@sha256:...` digests from `docker-compose.override.yml`
       (or your desired tags) into `docker-compose.yml`, and explicitly stop
       and remove the old `updater` container (Compose does not treat profiled
       services as orphans):
       ```bash
       docker compose --profile updater rm -sf updater
       ```
  4. Recreate containers without pulling so Docker Compose cannot fetch or fall
     back to a different version or cached tag:
     ```bash
     docker compose up -d --pull never --remove-orphans
     ```
  5. Re-query container IDs and confirm the running image IDs match step 2:
     ```bash
     NEW_BACKEND_ID="$(docker compose ps -q rustdesk-console)"
     NEW_WEB_ID="$(docker compose ps -q rustdesk-console-web)"
     docker inspect -f '{{.Name}} {{.Image}}' "$NEW_BACKEND_ID" "$NEW_WEB_ID"
     ```

## Standard Linux installation

Download the complete official backend archive matching the host CPU and libc,
verify its SHA-256, and extract it. Before running the installer, restrict
access to port `21114` (for example to localhost or a trusted LAN) until
first-run setup at `/setup` is complete; anyone who can reach `/setup` first
can create the administrator account. Open access only after setup is complete.
Run `sudo ./deployment/install-linux.sh`. Optional arguments are
`--backend-tag`, `--web-tag` and `--config` with a protected initial `KEY=value`
file. Releases must be stable, complete and mutually compatible.

The installer requires a fresh Linux host layout booted with systemd. It prepares
Python, SQLite, MySQL/MariaDB clients and flock through apt-get, dnf or apk; verifies
both bundles; creates the application account; and installs backend, web, updater
and job services. Existing data, configuration, service files and release links
are rejected. No arbitrary service or old installation is automatically adopted.
Initial administrator accounts are created from the web UI at
`http://<host>:21114/setup`; configuration remains in root-only
`/etc/rustdesk-console/backend.env`, and the installer binds the backend to
`127.0.0.1`.

| Path                                                   | Purpose                                          |
| ------------------------------------------------------ | ------------------------------------------------ |
| `/opt/rustdesk-console/releases/{backend,web}/VERSION` | Complete immutable release bundles               |
| `/opt/rustdesk-console/current-{backend,web,updater}`  | Managed release links                            |
| `/etc/rustdesk-console/`                               | Protected configuration and installation record  |
| `/var/lib/rustdesk-console/`                           | Business data                                    |
| `/var/lib/rustdesk-console-updater/`                   | Private journal, backups and immutable job links |
| `/var/lib/rustdesk-console-maintenance/`               | Persistent maintenance fence                     |
| `/run/rustdesk-console-updater/`                       | Restricted updater socket                        |

Fixed units are `rustdesk-console-backend.service`, `rustdesk-console-web.service`,
`rustdesk-console-updater.service` and `rustdesk-console-update-job@.service`.
Business services run as `rustdesk-console`. The backend runs official migrations
before starting, after the maintenance fence permits startup. Updater and jobs
hold deployment rights. Each job executes the old complete backend release through
an immutable per-job link, independently of the current updater link.

The installer verifies backend, web, proxied API and updater IPC before reporting
readiness. Fingerprints of configuration files, including the MySQL credential
file when present, block updates if those files change. Their contents are never
returned by the API. Direct executable/source deployments and Windows/macOS use
manual updates; see [database migrations](database-migrations.md) for manual CLI
migration commands.

## Data protection and recovery

SQLite uses a consistent database backup including committed WAL data and associated
business files. MySQL uses a logical backup of the application schema plus business
files. Set `DB_TYPE`, `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD` and
`DB_DATABASE` as appropriate, and explicitly confirm a dedicated schema with
`SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`.

The MySQL account needs PROCESS visibility and restore/inspection rights on its
schema, but not global CREATE DATABASE or SUPER. The adapter accepts the application's
InnoDB base-table layout. External writers, unsafe objects, inadequate permissions,
mismatched clients or insufficient storage block execution. Passwords are passed
through protected option files, never command-line arguments. Backups contain
sensitive business data and must remain private.

Preparation downloads and validates targets before downtime. Maintenance blocks
public business requests and background writes. The old services finish pending
work and stop before backup. Target migrations and startup verification run behind
the fence. Failed switching restores the old release and matching data only before
a durable commit decision. After `commit_decided` or `restore_decided`, recovery
never replays an old snapshot over newly accepted writes.

An unprovable recovery remains `recovery_required` with maintenance active. On
Linux, run `sudo rustdesk-console-recover JOB_UUID`. On Docker (`updater`
profile), confirm the Compose project volume names (`docker volume ls`) and run
the recorded immutable backend image with all required mounts and environment
variables (quote paths containing spaces):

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

For a legacy `1.12.x` compatibility deployment (where the interrupted job was
created by a `1.12.x` Compose updater), recover with the **original `1.12.x`
backend/worker image** and pass `SYSTEM_UPDATE_INSTALLATION` (not
`SYSTEM_UPDATE_STATE_DIR`):

```bash
docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "${CONSOLE_INSTALL_DIR}:${CONSOLE_INSTALL_DIR}" \
  -e "SYSTEM_UPDATE_INSTALLATION=${CONSOLE_INSTALL_DIR}/updater-state/installation.json" \
  '<original-1.12-image-digest>' \
  --system-update-mode=recover --job-id='<JOB_UUID>'
```

If the installation uses a custom Docker socket path instead of
`/var/run/docker.sock`, mount that socket at its in-container path and pass
`-e "DOCKER_SOCKET=<in-container-socket-path>"`.
Inspect the private journal and retained backup if automatic recovery refuses.
Do not start another job, delete locks, clear maintenance or replace data to hide
an unresolved state.

## Storage and release requirements

The installer budgets block-rounded archive staging and final copies per filesystem,
with 64 MiB headroom. Native preparation validates all archive paths, rejects links
and checks expanded allocation before extraction, retaining 16 MiB release headroom.
Backup/restore capacity depends on database and business-file size. Later I/O errors
use the normal protected recovery path; estimates do not reserve space.

On Linux systemd installations, current releases, backups and unresolved recovery
materials are retained and not automatically pruned. On Docker installations
using the new `updater` profile, older backups from completed (`succeeded`) jobs
beyond `SYSTEM_UPDATE_BACKUP_RETENTION` (default `3`) are pruned automatically,
while legacy `1.12.x` layouts retain unlimited backups unless
`SYSTEM_UPDATE_BACKUP_RETENTION` is explicitly configured; active jobs and
unresolved recovery materials (`recovery_required`, `failed`, `rolled_back`) are
always retained. Remove retained materials manually only after confirming that
no active or unresolved job needs them.

Maintainers supply a tested `peer_version_range` on release dispatch. Docker and
native bundles share a fixed version and source commit. `update-manifest.json` is
published only after all release artifacts are complete and verified. Both manifests
must declare mutual compatibility and matching update/maintenance protocols; a tag
alone cannot authorize an update.

Complete bundles contain build identity, native modules and templates. Linux glibc
SEA builds use the Node 24 Debian Bookworm baseline, rebuild sqlite3 there, and verify
native modules load. Packaging converts internal links to regular files because
installers reject archive links. Release qualification must exercise Docker/Linux
with SQLite/MySQL, recovery, helper replacement, reboot and post-decision writes;
unit tests or unpublished local fixtures do not prove official release execution.

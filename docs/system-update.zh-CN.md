# 系统更新与恢复

[English](system-update.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](guide.zh-CN.md)

管理员可在控制台使用 **更新系统（Update system）**，将后端与前端同步升级至相互匹配的官方稳定版本。已处于目标版本的组件将保持不变。如更新中途意外中断，可继续执行恢复；所有更新均须由管理员主动触发，系统不会自动升级。

---

## Docker 部署

> [!TIP]
> **推荐方式（全新 Linux / macOS 主机）**：运行一键安装脚本，在交互向导中勾选 `updater` 即可自动完成配置与启动；如需手动通过 Docker Compose 部署，或为现有 Compose 实例开启界面一键更新，请按下方步骤操作。

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
```

**macOS（Docker Desktop）**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

### 第一步：准备配置文件

- **全新部署**：在 Linux Docker 宿主机上创建部署目录，下载官方 `docker-compose.yml` 与 `.env.example`，并复制生成 `.env`：

  ```bash
  mkdir -p rustdesk-console && cd rustdesk-console
  curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
  curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
  cp .env.example .env
  ```

- **已有 Compose 部署**：保留现有的 `.env`，**切勿**用 `.env.example` 覆盖（否则会丢失原有 `JWT_SECRET` 与数据库配置）。进入现有部署目录，按需更新 `docker-compose.yml`，并在第二步直接编辑原 `.env` 添加 `COMPOSE_PROFILES=updater`（或 `server,updater`）。

*（如宿主机无法直连 `raw.githubusercontent.com`，亦可从仓库手动下载 [`docker-compose.yml`](../docker-compose.yml) 与 [`.env.example`](../.env.example) 至同一目录；全新部署时将 `.env.example` 重命名为 `.env`。）*

### 第二步：生成 `JWT_SECRET` 并配置 `.env`

生成 64 位随机字符串，用作登录会话的签名密钥：

```bash
openssl rand -hex 32
```

编辑 `.env`，将生成的密钥填入 `JWT_SECRET`，并按需启用 `updater` 与其他可选项。以下为开启界面一键更新的完整 `.env` 参考配置：

```dotenv
# 必填：填入上述 openssl rand -hex 32 生成的随机字符串
JWT_SECRET=请替换为上面生成的64位随机字符串

# 启用界面一键更新（如采用手动更新，删除或注释此行即可）
COMPOSE_PROFILES=updater
# 如需同时部署配套 hbbs/hbbr 服务端，合并填写两个 profile：
# COMPOSE_PROFILES=server,updater

# 可选：切换三个官方镜像（backend、web、updater）的镜像源，默认 docker.io（末尾不加斜杠）
# CONSOLE_IMAGE_REGISTRY=ghcr.io
# CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com

# 可选：更新成功后自动保留的备份数量（默认 3；设为 0 或 unlimited 表示全部保留）
# SYSTEM_UPDATE_BACKUP_RETENTION=3

# 可选：仅在使用 MySQL / MariaDB 并启用界面一键更新时开启（见下方 MySQL 权限章节）
# SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true

# 可选：供 updater 拉取发版清单时使用的 HTTPS 代理或只读 GitHub Token
# HTTPS_PROXY=http://192.168.1.2:7890
# NO_PROXY=localhost,127.0.0.1
# GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx
```

> [!NOTE]
> `.env` 包含 `JWT_SECRET`、数据库密码及 `GITHUB_TOKEN` 等敏感信息，请仅保存在服务器本地，切勿在公开 Issue 或截图中泄露，亦勿提交至 Git 仓库。

未设置 `COMPOSE_PROFILES` 时，Docker Compose 默认仅启动前端（`rustdesk-console-web`）与后端（`rustdesk-console`，以 UID/GID `1000` 运行）两个容器。控制台界面仍会正常显示版本检查与更新日志，随时可按第四步执行手动更新。只要 `updater` 与 `rustdesk-console`、`rustdesk-console-web` 共同运行，无论是通过 `docker compose -f <file>`，还是群晖 Container Manager、Portainer、fnOS 启动的项目，均支持界面一键更新。

### 第三步：启动容器并完成初始化

启动服务并确认容器状态：

```bash
docker compose up -d
docker compose ps
```

确认 `rustdesk-console`、`rustdesk-console-web` 以及（启用一键更新时的）`updater` 都处于 `Up` 状态。

在服务器防火墙或云主机安全组放行 `21114` 端口，然后在浏览器打开 `http://<服务器IP>:21114/setup` 创建初始管理员账号。公网使用时请在 `21114` 前面加上 HTTPS 反向代理。

### 第四步：在网页端一键更新（或手动更新）

- **在网页端一键更新（已启用 `updater`）**：
  1. 用管理员账号登录控制台，打开 **更新系统（Update system）** 页面。
  2. 查看检测到的新稳定版本和更新说明。
  3. 点击确认更新，等待系统自动完成数据备份、数据库迁移、容器切换和健康检查。
- **手动更新（未启用 `updater`）**：
  ```bash
  docker compose pull
  docker compose up -d
  ```
  *（亦可通过 Portainer、GitOps 或现有编排工具拉取新镜像并重建容器。）*

### 一键更新原理与流程

1. **低权限业务容器**：`rustdesk-console` 以 UID/GID `1000` 运行，不挂载 `/var/run/docker.sock`，不挂载 `updater-state`，也不接收 `GITHUB_TOKEN`。它只以只读方式挂载 `updater-ipc` 和 `updater-maintenance` 两个卷，把经过登录校验的管理员更新请求通过 `/run/rustdesk-console-updater/control.sock` 转发给 `updater`。
2. **专用 `updater` 容器与临时更新容器**：`updater` 容器（`--system-update-mode=docker-daemon`）负责初始化仅 root 可访问的 `/var/lib/rustdesk-console-updater/state`（权限 `0700`，位于 `updater-state` 卷中）、`/var/lib/rustdesk-console-maintenance/maintenance.json` 以及 `/run/rustdesk-console-updater/control.sock`（权限 `0660`，GID `1000`）。管理员确认升级后，`updater` 通过 `/var/run/docker.sock` 启动临时更新容器（`rustdesk-console-update-<jobId>`），继承当前的 `/data`、`updater-state`、`updater-ipc`、`updater-maintenance` 与 Docker socket 挂载。
3. **官方镜像源与摘要校验**：自动支持 Docker Hub（`databk/...`）、GitHub Container Registry（`ghcr.io/databk/...`）与阿里云 ACR（`crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com/databk/...`）。更新器会从当前容器所在的官方镜像源，按经过校验的镜像摘要（SHA-256）拉取新镜像（`rustdesk-console` 与 `updater` 必须来自同一官方镜像源）。离线环境与私有镜像仓库不支持在线更新，请改用手动更新。
4. **安全切换与自动回滚**：切换版本时，临时更新容器依次执行以下步骤：
   - 停止 `web` 与 `backend`，备份 SQLite（调用内置 SQLite 在线备份 API）或 MySQL 以及 `DATA_DIR` 中的业务文件（同机部署的 `hbbs`/`hbbr` 目录 `data/server`、`data/server-relay` 与 `data/management` 不受影响）；
   - 将保留的旧容器 `<name>-previous-<planPrefix>` 的重启策略修改为 `RestartPolicy: no`，防止 Docker 或宿主机重启时重新启动原 `restart: always` 旧容器；
   - 基于经过校验的镜像摘要（SHA-256）创建新容器，保留原有自定义配置（环境变量、固定端口映射、挂载目录、Compose 标签与网络），并合并新镜像的默认配置；
   - 检查新容器健康状态、静态资源与更新器 IPC，按需更新 `updater` 自身，确认成功后更新本地 `:latest` 标签并清理临时更新容器；如任一步骤失败，则自动回滚容器、原重启策略、`:latest` 标签与备份数据。

### 卷与路径说明

默认模板采用 Docker 命名卷，可避免宿主机目录层级过深导致 Linux Unix 域套接字路径超出长度限制（旧版宿主机路径挂载或自定义宿主机套接字路径仍受系统路径长度限制）。

| 路径 / 卷 | 用途 |
| :--- | :--- |
| `data/` | SQLite 数据库与业务文件，归属 UID/GID `1000` |
| `updater-state`（`/var/lib/rustdesk-console-updater`） | 仅 root 可访问（`0700`）的更新计划、任务日志与恢复备份（仅 `updater` 挂载） |
| `updater-ipc`（`/run/rustdesk-console-updater`） | 专用 Unix 套接字（`0660`，GID `1000`），由 API 容器只读挂载 |
| `updater-maintenance`（`/var/lib/rustdesk-console-maintenance`） | 持久化维护模式标记文件（`maintenance.json`），由 API 容器只读挂载 |

> [!WARNING]
> **请勿随意修改 Compose 项目名称。** 命名卷（`updater-state`、`updater-ipc`、`updater-maintenance`）按 Compose 项目名称存放在 Docker 数据目录（通常为 `/var/lib/docker/volumes/`）下。执行 `docker compose down -v`、重命名项目目录或变更 `-p <project>`，均会导致原有 `updater-state` 被删除或无法定位（其中的任务日志与恢复备份也将丢失）。更新或恢复任务未完成前，切勿执行 `down -v`。

### 安全说明与备份保留

- **Docker socket 隔离**：未启用 `updater` profile 时，没有任何容器挂载 `/var/run/docker.sock`。启用后，仅 `updater` 与临时更新容器挂载该套接字——将其与对外提供服务的 API 容器隔离，有助于降低直接逃逸风险。**需注意，即使未启用 `privileged: true`，挂载 `/var/run/docker.sock` 仍意味着容器具备宿主机的容器管理权限**，且 `updater` 会执行来自 `updater-ipc` 的更新指令。请妥善保护 `.env`、宿主机挂载目录与管理员账号；若部署环境不允许挂载 Docker socket，请保持 `updater` 关闭并改用手动更新。
- **备份自动清理**：新版 `updater` profile 默认仅保留最近 `SYSTEM_UPDATE_BACKUP_RETENTION` 份成功更新的备份（默认 `3` 份；设为 `0` 或 `unlimited` 可关闭自动清理）。旧版 `1.12.x` Compose 部署若未显式设置此项，则保持不限数量（`0`）。进行中的任务，以及 `recovery_required`、`failed`、`rolled_back` 状态的备份永远不会被自动清理。

### 预检规则、代理与切换镜像源

`updater` profile 直接管理运行中的容器状态，不会挂载或修改外部 `docker-compose.yml` 文件，亦不会更改 Portainer、群晖 Container Manager 等管理工具的内部配置。因此每次在线更新前均会执行严格预检。

<details>
<summary>展开完整预检清单、Docker Engine API 要求与代理 / 镜像源设置</summary>

- **标签追踪与单实例限制**：`rustdesk-console`、`rustdesk-console-web` 与 `updater` 必须使用 `:latest` 标签，同一台 Docker 宿主机上仅允许一套使用该官方仓库的 Console 部署，且 `rustdesk-console` 与 `updater` 必须使用同一官方镜像源。若未配合更新器管理的 override 文件而直接固定版本号或摘要（例如 `:1.12.2` 或 `@sha256:...`），或同一宿主机上部署了多套共用同一官方 `:latest` 仓库的实例，预检将直接拦截，因为更新器无法改写外部配置文件。更新成功后同步本地 `:latest` 标签，**仅对后续复用本地缓存镜像重建容器的场景有效**；如执行手动拉取（`docker compose pull`、`--pull always`、`pull_policy` 规则或清理镜像）、迁移宿主机，或使用 GitOps / Portainer 重新部署，请直接更新外部 `docker-compose.yml` 或部署配置。
- **挂载隔离与存储结构**：`rustdesk-console` 必须配置 `SYSTEM_UPDATE_MAINTENANCE_FILE`，并与 `updater` 挂载完全一致的 `updater-maintenance` 与 `updater-ipc`，且均须设为**只读**（`:ro`）。`rustdesk-console` 与 `rustdesk-console-web` 均不可挂载 `updater-state`（或任何重叠路径）与 `/var/run/docker.sock`。在 `DATA_DIR` 下额外嵌套挂载子目录或单个数据库文件同样会被预检拦截，确保备份与回滚覆盖完整的业务数据目录。
- **固定宿主机端口**：映射到宿主机的端口必须为固定端口；使用 `-P` 或 `HostPort: ""` 等随机/动态端口会被预检拦截，防止容器重建时监听端口发生变动。
- **禁止 `AutoRemove`**：由当前部署管理的容器不可开启 `AutoRemove`（`--rm`）；预检与停服前检查均会在停止任何服务前将其拦截。
- **独立 Linux Docker Engine**：要求运行在独立的 Linux Docker Engine / Docker Compose 上，最低需要 API `1.41+`，程序通过 `/version` 自动协商至经过测试的 `1.52` 版本或守护进程的 `MinAPIVersion`。个别特性依赖更高 API 版本——单端点静态 MAC 需要 `1.44+`，`VolumeOptions.Subpath` 需要 `1.45+`，端点 `GwPriority` 需要 `1.48+`。Docker Swarm、Kubernetes、Nomad，以及指向被替换容器的跨容器引用（如 `network_mode`、`ipc`、`pid` 设为 `container:...` 或 `volumes_from`）均会被预检拦截。
- **代理与切换镜像源**：
  - 如需通过代理访问外部网络，可在 `.env` 中配置 `HTTPS_PROXY`（以及可选的 `NO_PROXY`），`docker-compose.yml` 会将其传递给 `updater` 与临时更新容器。`HTTP_PROXY` 与 `ALL_PROXY` 在更新器启动时会被清除，确保拉取更新清单走 HTTPS 代理，而容器内部 HTTP 健康检查保持直连。
  - 在 `.env` 中设置 `CONSOLE_IMAGE_REGISTRY`（默认 `docker.io`，末尾不加斜杠），可将 `rustdesk-console`、`rustdesk-console-web` 与 `updater` 三个镜像统一切换至 Docker Hub、GHCR 或阿里云 ACR。

</details>

### 现有的 3 容器 Compose 部署（`1.12.x`）

仍在使用旧版 3 容器 `docker-compose.yml`（包含 `rustdesk-console`、`rustdesk-console-web` 及带有 `CONSOLE_INSTALL_DIR` 与 `docker-compose.override.yml` 的 `updater`）的部署**无需**立即修改，系统将平滑过渡，不会中断进行中的 `1.12.x` 升级任务（升级过程仍存在正常短暂停服）：

- **兼容过渡**：从 `1.12.x` 发起的升级仍由原 `1.12.x` worker 执行完成，新版 `updater` 容器在 `control.sock` 上提供兼容过渡。
- **继续同步 override**：更新完成后，`updater` 切换至统一的 Docker Engine 守护进程，继续负责后续一键更新，并保持 `docker-compose.override.yml` 同步（失败时一并回滚），防止后续执行 `docker compose up -d` 时意外降级。
- **任务中断保护**：若某项 `1.12.x` 任务在过渡完成前中断（处于 `running` 或 `recovery_required`），`updater` 将保持只读待命，并最多尝试重启已停止的旧版 worker 三次；如需人工介入，将直接输出使用原 `1.12.x` 镜像的恢复命令，待恢复完成后再切换。

<details>
<summary>可选：从旧版 <code>1.12.x</code> 三容器布局迁移到新版 <code>docker-compose.yml</code> 的完整步骤</summary>

如需迁移至新版 `docker-compose.yml`（默认双容器手动更新，或不再依赖 `CONSOLE_INSTALL_DIR` 与 `docker-compose.override.yml` 的新版 `updater` profile），**迁移过程中务必保持当前运行的精确镜像版本与镜像源不变**，避免将原 GHCR/ACR 摘要运行的版本误切回本地陈旧的 Docker Hub `:latest` 缓存。

1. 先在旧版 3 容器布局下完成或恢复所有进行中及失败的任务（恢复完成前保留日志与备份），并确认维护模式已关闭。
2. 查询当前容器 ID，并记录当前使用的镜像引用与精确镜像 ID：
   ```bash
   BACKEND_ID="$(docker compose ps -q rustdesk-console)"
   WEB_ID="$(docker compose ps -q rustdesk-console-web)"
   test -n "$BACKEND_ID" && test -n "$WEB_ID"
   docker inspect -f '{{.Name}} {{.Config.Image}} -> {{.Image}}' \
     "$BACKEND_ID" "$WEB_ID"
   ```
3. 使用新版模板替换 `docker-compose.yml`，移除 `docker-compose.override.yml`，并从 `.env` 中删除 `CONSOLE_INSTALL_DIR`，同时保持当前运行镜像不变：
   - **继续使用界面一键更新（`updater` profile）**：在 `.env` 中设置 `COMPOSE_PROFILES=updater`（如同时启用了 `hbbs`/`hbbr` 则设为 `COMPOSE_PROFILES=server,updater`），将当前运行的镜像 ID 标记为**同一**官方仓库的 `:latest` 标签（例如原 `docker-compose.override.yml` 使用 GHCR，则标记为 `ghcr.io/databk/...:latest`），并在 `docker-compose.yml` 中为 `rustdesk-console`、`rustdesk-console-web` 与 `updater` 统一指定 `<same-repo>:latest`：
     ```bash
     docker tag "$(docker inspect -f '{{.Image}}' "$BACKEND_ID")" <same-backend-repo>:latest
     docker tag "$(docker inspect -f '{{.Image}}' "$WEB_ID")" <same-web-repo>:latest
     ```
   - **切换为默认双容器（手动更新）**：不在 `COMPOSE_PROFILES` 中包含 `updater`，将 `docker-compose.override.yml` 中的 `<repo>@sha256:...` 摘要（或目标标签）写入 `docker-compose.yml`，并手动停止、移除旧的 `updater` 容器（Compose 不会将带 profile 的服务作为孤儿容器清理）：
     ```bash
     docker compose --profile updater rm -sf updater
     ```
4. 使用 `--pull never` 重建容器，防止 Docker Compose 自动拉取新镜像或回退至其他缓存标签：
   ```bash
   docker compose up -d --pull never --remove-orphans
   ```
5. 重新查询容器 ID，确认运行中的镜像 ID 与第 2 步完全一致：
   ```bash
   NEW_BACKEND_ID="$(docker compose ps -q rustdesk-console)"
   NEW_WEB_ID="$(docker compose ps -q rustdesk-console-web)"
   docker inspect -f '{{.Name}} {{.Image}}' "$NEW_BACKEND_ID" "$NEW_WEB_ID"
   ```

</details>

---

## 标准 Linux 安装

在未安装 Docker 的全新 Linux `systemd` 主机上，既可以用一键脚本安装，也可以手动下载、校验压缩包并执行安装脚本。

### 方式一：一键脚本安装（推荐）

运行以下命令，直接进入 Linux `systemd` 模式安装（也可省略 `-s -- --mode systemd` 在交互界面中手动选择）：

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh -s -- --mode systemd
```

### 方式二：手动下载、校验并安装

**第一步：查看宿主机 CPU 架构和 C 运行库（libc）**

```bash
uname -m && ldd --version
```

根据输出结果，从 [GitHub Releases](https://github.com/databk/rustdesk-console/releases) 选择对应的官方后端压缩包：

| `uname -m` | `ldd --version` | 对应压缩包文件名 |
| :--- | :--- | :--- |
| `x86_64` | GNU libc（Debian、Ubuntu、RHEL 等） | `rustdesk-console-linux-x64.tar.gz` |
| `aarch64` | GNU libc | `rustdesk-console-linux-arm64.tar.gz` |
| `x86_64` | musl（如 Alpine） | `rustdesk-console-linux-x64-musl.tar.gz` |
| `aarch64` | musl | `rustdesk-console-linux-arm64-musl.tar.gz` |

**第二步：下载压缩包并核对 SHA-256 校验值**

每个官方稳定版都会附带 `update-manifest.json`，里面记录了所有 Linux 压缩包的官方 SHA-256 摘要（GitHub Releases 页面上也会列出各文件摘要）：

```bash
TAG="1.15.0"   # 请替换为 GitHub Releases 上的目标稳定版标签
ARCHIVE="rustdesk-console-linux-x64.tar.gz"

curl -fsSLO "https://github.com/databk/rustdesk-console/releases/download/${TAG}/${ARCHIVE}"
curl -fsSLO "https://github.com/databk/rustdesk-console/releases/download/${TAG}/update-manifest.json"

# 从 update-manifest.json 提取官方 SHA-256，并用 sha256sum 校验
EXPECTED_SHA="$(python3 -c 'import json,sys; d=json.load(open("update-manifest.json")); print(next(a["sha256"] for a in d["artifacts"] if a["name"]==sys.argv[1]))' "${ARCHIVE}")"
printf '%s  %s\n' "${EXPECTED_SHA}" "${ARCHIVE}" | sha256sum -c -
```

**第三步：解压并执行 `install-linux.sh`**

先解压已校验的压缩包，再从下面两种安装方式中**二选一**执行（`install-linux.sh` 会拒绝覆盖已有安装）：

```bash
mkdir -p rustdesk-console-bundle
tar -xzf "${ARCHIVE}" -C rustdesk-console-bundle
cd rustdesk-console-bundle
```

- **方式 A — 默认安装**（安装最新相互兼容的前后端版本，默认使用 SQLite）：

  ```bash
  sudo ./deployment/install-linux.sh
  ```

- **方式 B — 指定版本或自定义初始配置**（如 MySQL/MariaDB 配置或自定义 `JWT_SECRET`）：先准备一个仅 root 可读写的初始环境配置文件（如 `./my-init.env`，每行一条 `KEY=value`），再携带 `--config` 与版本参数安装：

```dotenv
# 可选：不填时 install-linux.sh 会自动生成随机 JWT_SECRET
JWT_SECRET=请替换为随机生成的64位字符串

# 可选：改用 MySQL / MariaDB（默认使用 SQLite）
# DB_TYPE=mysql
# DB_HOST=127.0.0.1
# DB_PORT=3306
# DB_USERNAME=rustdesk_console
# DB_PASSWORD=请替换为强密码
# DB_DATABASE=rustdesk_console
# SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true
```

再带上 `--backend-tag`、`--web-tag` 和 `--config` 执行安装：

```bash
sudo ./deployment/install-linux.sh \
  --backend-tag 1.15.0 \
  --web-tag 1.9.0 \
  --config ./my-init.env
```

指定的版本必须是完整且相互兼容的稳定版。

**第四步：检查服务状态并完成初始化**

```bash
sudo systemctl status rustdesk-console-backend rustdesk-console-web rustdesk-console-updater
```

确认三个服务都处于 `active (running)` 状态，并在防火墙放行 `21114` 端口，随后打开 `http://<服务器IP>:21114/setup` 创建初始管理员账号。

### 主机要求与 systemd 服务

- **全新 systemd 主机**：安装脚本通过 `apt-get`、`dnf` 或 `apk` 安装 Python、SQLite、MySQL/MariaDB 客户端与 `flock`，校验前后端压缩包，创建专用 `rustdesk-console` 系统用户并配置全部 systemd 服务。若主机已存在残留数据、配置、服务文件或版本符号链接，脚本将直接退出，不会接管既有环境。
- **初始化与配置**：安装完成后访问 `http://<服务器IP>:21114/setup` 创建初始管理员账号；配置文件保存在仅 root 可读写的 `/etc/rustdesk-console/backend.env` 中。
- **安装的 systemd 单元**：`rustdesk-console-backend.service`、`rustdesk-console-web.service`、`rustdesk-console-updater.service` 与 `rustdesk-console-update-job@.service`。业务服务以 `rustdesk-console` 身份运行；只要维护模式允许启动，后端就会先执行官方数据库迁移再对外提供服务。更新器与更新任务具备部署权限，每次更新任务均通过专属版本链接执行旧版完整后端包，不依赖当前的 `current-updater` 链接。
- **就绪检查与手动平台**：脚本完成前会依次检查后端、前端、代理 API 与更新器 IPC。若配置文件（含 MySQL 凭据文件）在系统外被修改，校验指纹将阻止在线更新，API 亦不会暴露文件内容。独立可执行文件、源码部署及 Windows/macOS 环境请采用手动更新，数据库迁移命令见 [数据库迁移](database-migrations.zh-CN.md)。

| 路径 | 用途 |
| :--- | :--- |
| `/opt/rustdesk-console/releases/{backend,web}/VERSION` | 历史版本目录 |
| `/opt/rustdesk-console/current-{backend,web,updater}` | 指向当前版本的符号链接 |
| `/etc/rustdesk-console/` | 配置文件（`backend.env`，仅 root 可读写）与安装记录 |
| `/var/lib/rustdesk-console/` | 业务数据 |
| `/var/lib/rustdesk-console-updater/` | 私有任务日志、备份与专属任务版本链接 |
| `/var/lib/rustdesk-console-maintenance/` | 持久化维护模式目录 |
| `/run/rustdesk-console-updater/` | 专用更新器套接字 |

---

## 数据保护与恢复

### 数据库备份与 MySQL 权限

- **SQLite**：会连同已提交的 WAL 数据以及相关业务文件一起做一致性备份。
- **MySQL / MariaDB**：对应用数据库做逻辑备份，并一并备份业务文件。按需配置 `DB_TYPE`、`DB_HOST`、`DB_PORT`、`DB_USERNAME`、`DB_PASSWORD` 和 `DB_DATABASE`，同时设置 `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true` 确认该库专供 Console 使用。
- **权限与安全检查**：MySQL 账号仅需全局 `PROCESS` 权限及目标库上的备份、恢复与检查权限，无需全局 `CREATE DATABASE` 或 `SUPER`。仅支持本应用的 InnoDB 基础表结构；若检测到外部写入、不支持的数据库对象、权限不足、客户端版本不匹配或磁盘空间不足，均会在变更前中止更新。密码通过临时生成的私有选项文件传递，不会出现在命令行参数中。备份包含真实业务数据，请妥善保密。

以 MySQL / MariaDB 管理员身份执行以下 SQL，即可创建专用数据库并授予在线备份与恢复所需的准确权限（按实际网络环境将 `'%'` 替换为 `'127.0.0.1'` 或 Docker 网段）：

```sql
CREATE DATABASE IF NOT EXISTS `rustdesk_console`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER 'rustdesk_console'@'%' IDENTIFIED BY '请替换为强密码';

GRANT PROCESS ON *.* TO 'rustdesk_console'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX,
      LOCK TABLES, REFERENCES, SHOW VIEW, TRIGGER, EVENT, EXECUTE, ALTER ROUTINE
  ON `rustdesk_console`.* TO 'rustdesk_console'@'%';

FLUSH PRIVILEGES;
```

然后在 `.env`（或 systemd 安装时的 `--config ./my-init.env`）中填写对应配置：

```dotenv
# MySQL 8.0+ 填 mysql，MariaDB 10.11+ / 11.x 填 mariadb
DB_TYPE=mysql
# 本机 systemd 部署可填 127.0.0.1；Docker Compose 请填写数据库服务名或后端容器可达的宿主机地址
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=rustdesk_console
DB_PASSWORD=请替换为强密码
DB_DATABASE=rustdesk_console
SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true
```

### 维护模式与回滚时机

1. **停服前准备**：目标版本先完成下载与校验，期间服务正常运行。
2. **停服与备份**：进入维护模式后，系统会拦截外部业务请求和后台写入；等旧服务处理完当前请求并停止后，再开始备份。
3. **维护模式下切换**：新版本的数据库迁移和启动检查都在维护模式下完成。
4. **不可逆提交点**：在正式确认提交前，若任一步骤失败，均会回滚至旧版本与对应备份。一旦越过 `commit_decided` 或 `restore_decided` 节点，恢复程序绝不会使用旧备份覆盖已放行的新写入数据。

### 手动恢复（`recovery_required`）

若更新器无法确认自动恢复绝对安全，将停止在 `recovery_required` 状态，并保持维护模式开启。

- **Linux systemd 部署**：
  ```bash
  sudo rustdesk-console-recover JOB_UUID
  ```

- **Docker（`updater` profile）部署**：先通过 `docker volume ls` 确认 Compose 项目的卷名，再使用已记录并校验过的后端镜像摘要（SHA-256），配合完整挂载与环境变量执行恢复（若路径包含空格，请添加引号）：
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

- **旧版 `1.12.x` Docker 部署**：如果中断的任务是由 `1.12.x` Compose 更新器发起的，请用**原来的 `1.12.x` 后端/worker 镜像**，并传入 `SYSTEM_UPDATE_INSTALLATION`（不是 `SYSTEM_UPDATE_STATE_DIR`）：
  ```bash
  docker run --rm \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "${CONSOLE_INSTALL_DIR}:${CONSOLE_INSTALL_DIR}" \
    -e "SYSTEM_UPDATE_INSTALLATION=${CONSOLE_INSTALL_DIR}/updater-state/installation.json" \
    '<original-1.12-image-digest>' \
    --system-update-mode=recover --job-id='<JOB_UUID>'
  ```

- **自定义 Docker socket 路径**：若宿主机使用的并非默认 `/var/run/docker.sock`，请将其挂载至容器内对应路径并附加 `-e "DOCKER_SOCKET=<in-container-socket-path>"`。

> [!CAUTION]
> 自动恢复拒绝继续时，请先查看私有任务日志与保留的备份。**切勿**通过发起新更新、删除锁文件、强制关闭维护模式或手动覆盖数据目录来绕过异常状态。

---

## 存储与发版要求

- **磁盘空间检查**：安装脚本按文件系统计算归档暂存与最终复制所需空间（按块对齐），并额外保留 `64 MiB` 余量。原生更新准备阶段会在解压前校验所有文件路径、拒绝符号链接，并核对解压后占用且保留 `16 MiB` 余量。备份与恢复所需空间取决于数据库与业务文件大小；若中途发生磁盘读写错误，将进入标准恢复流程（空间检查不会预分配磁盘空间）。
- **备份保留规则**：
  - **Linux systemd**：历史版本目录、备份及未完成的恢复文件均会持续保留，不会自动删除。
  - **Docker（`updater` profile）**：超过 `SYSTEM_UPDATE_BACKUP_RETENTION`（默认 `3`）份的成功（`succeeded`）任务备份会自动清理；旧版 `1.12.x` 部署未单独设置时默认不清理。进行中的任务与未解决的恢复文件（`recovery_required`、`failed`、`rolled_back`）永久保留。请确认无任何任务需要后再手动清理。
- **清单与版本匹配**：维护者发版时会指定经过测试的 `peer_version_range`。Docker 镜像与原生安装包共用同一版本号与代码提交；所有发版产物构建并校验通过后，才会发布 `update-manifest.json`。前后端清单必须相互声明兼容并匹配更新与维护协议，仅创建 Git 标签不会触发更新授权。
- **打包与发版验收**：完整安装包包含构建信息、原生模块与模板文件。Linux glibc SEA 包基于 Node 24 Debian Bookworm 环境构建，并在该环境下重编 `sqlite3` 且验证原生模块加载正常。因安装脚本拒绝压缩包内的符号链接，打包时会将内部链接转为普通文件。发版验收在 Docker 与 Linux 环境下实测 SQLite 与 MySQL 升级、故障恢复、临时更新容器替换、宿主机重启及越过提交点后的写入场景；不可仅以单元测试或本地测试文件替代真实发版验证。

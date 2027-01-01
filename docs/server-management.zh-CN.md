# RustDesk 服务器管理（hbbs / hbbr）

[English](server-management.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](guide.zh-CN.md)

Console 仅需连接 `hbbs` 的管理 API（`/v1`），即可同时管理 `hbbs` 与所有接入的 `hbbr` 中继节点。在网页端操作时，请求先发往 Console 的 NestJS 后端（`/api/servers`），校验登录身份与服务器权限后再转发至 `hbbs`；各 `hbbr` 中继主动连接 `hbbs` 的 WebSocket，由 `hbbs` 统一转发管理指令。因此整个部署仅需配置一个管理地址与一组令牌——无需在各节点单独安装 Agent，无需共享文件目录，浏览器亦不会接触任何服务器管理凭据。原有 RustDesk 客户端通信协议保持完全兼容。

---

## 使用 `server` profile 进行 Compose 部署

按下面四步即可通过 Docker Compose 将 `databk/rustdesk-server`（`hbbs` 和 `hbbr`）与 Console 一起部署并接入管理。

### 第一步：准备目录与配置文件

全新部署时，创建部署目录并下载官方 `docker-compose.yml` 与 `.env.example`：

```bash
mkdir -p rustdesk-console && cd rustdesk-console
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
cp .env.example .env
```

*（备用方式：从仓库手动下载 [`docker-compose.yml`](../docker-compose.yml) 与 [`.env.example`](../.env.example) 至同一目录，并将 `.env.example` 重命名为 `.env`。如已使用官方 `docker-compose.yml` 部署 Console，可直接留在原目录并编辑现有 `.env`。）*

### 第二步：生成密钥并编辑 `.env`

执行两次 `openssl rand -hex 32`——第一次用作 `JWT_SECRET`（已有部署沿用原值），第二次用作 `SERVER_MANAGEMENT_TOKEN`（要求至少 32 位随机字符，作为 `RD_MANAGEMENT_TOKEN` 传入 `hbbs`/`hbbr` 容器）：

```bash
# 1) 生成 JWT_SECRET（全新部署时需要）
openssl rand -hex 32

# 2) 生成 SERVER_MANAGEMENT_TOKEN（至少 32 位随机字符）
openssl rand -hex 32
```

编辑 `.env`，填写公网中继地址与上述密钥：

```dotenv
# 必填：Console 登录会话签名密钥
JWT_SECRET=请替换为第一次生成的64位随机字符串

# 启用内置的 hbbs 与 hbbr 容器
COMPOSE_PROFILES=server
# 如同时启用界面一键更新，改为：
# COMPOSE_PROFILES=server,updater

# 告知 RustDesk 客户端的公网中继地址与端口
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117

# Console、hbbs 与 hbbr 共用的管理令牌（至少 32 位随机字符）
SERVER_MANAGEMENT_TOKEN=请替换为第二次生成的64位随机字符串
```

请将 `COMPOSE_PROFILES` 写入 `.env`，勿通过临时命令行环境变量传入，确保后续每次 `docker compose` 均管理同一组容器。当 `COMPOSE_PROFILES` 不包含 `server` 时，`hbbs` 与 `hbbr` 不会启动，也不会开放对应端口。

### 第三步：放行端口、启动服务并获取服务器公钥

在服务器防火墙或云主机安全组放行以下端口：

- `21114`（TCP）—— Console 控制台网页（公网使用时请前置 HTTPS 反向代理）
- `21115`、`21116`、`21117`、`21118`、`21119`（TCP）—— RustDesk `hbbs` 与 `hbbr` 服务端口
- `21116`（UDP）—— RustDesk 设备注册与打洞端口

*（管理端口 `21120` 仅在 Docker 内网监听，无需在防火墙对外放行。）*

启动容器、检查状态与日志，并读取自动生成的服务器公钥：

```bash
docker compose up -d
docker compose ps
docker compose logs --tail 50 hbbs hbbr
cat ./data/server/id_ed25519.pub
```

记录 `cat ./data/server/id_ed25519.pub` 输出的整行字符串——该值即用于 RustDesk 桌面客户端（配合域名或 IP）及后续 Console 网页远控配置的 **Key（服务器公钥）**。如为首次部署 Console，请访问 `http://<服务器IP>:21114/setup` 创建初始管理员账号。

### 第四步：在 Console 中连接 `hbbs`

Console 会把服务器管理连接信息保存在自身数据库中。用超级管理员登录控制台，打开 **设置 → 服务器管理连接**，按表填写：

| 字段 | 填写值（Compose `server` profile） | 说明 |
| :--- | :--- | :--- |
| **管理地址** | `http://hbbs:21120` | 留空则会关闭服务器管理功能 |
| **管理令牌** | 与 `.env` 中 `SERVER_MANAGEMENT_TOKEN` 完全一致 | 以后修改令牌时，需同步更新 `.env`、执行 `docker compose --profile server up -d` 重建 `hbbs` 和 `hbbr` 容器，并更新控制台中的令牌 |
| **节点 ID** | `primary`（或其他唯一 ID，如 `local`） | 建议与各中继的 `RD_RELAY_ID` 区分开 |
| **节点名称** | 如 `主服务器` | 在控制台界面展示的名称 |

点击 **保存**，然后打开 **服务器管理** 页面，确认主节点 `hbbs` 和中继 `relay-1` 均显示在线。

> [!NOTE]
> `hbbs` 与 `hbbr` 容器以 `root` 身份读写 `./data/server` 与 `./data/server-relay`，Console 更新不会修改这两个目录。服务器管理功能与可选的 `updater` profile 相互独立——后端 API 与服务器管理均不挂载 `/var/run/docker.sock`，更新器亦不会启动、停止或升级 `hbbs`/`hbbr`。

### 容器布局与数据目录

`server` profile 使用 `databk/rustdesk-server` 镜像，要求高于 `1.0.1` 的版本（内置管理 API）。启用后会新增两个容器：

- **`hbbs`**：通过 `RD_MANAGEMENT_BIND`、`RD_MANAGEMENT_TOKEN` 与 `RD_MANAGEMENT_DIR`（保存在 `./data/server` 内）开启管理 API。
- **`hbbr`**：通过 `RD_HBBS_API_URL=ws://hbbs:21120/v1/control` 主动连接 `hbbs` 的 WebSocket 完成注册，并使用同一 `RD_MANAGEMENT_TOKEN` 鉴权（地址包含 `/v1/control` 路径）。节点标识由 `RD_RELAY_ID` 指定，对外提供的中继地址由 `RD_RELAY_ADDRESS` 指定。
  - **多中继部署**：复制 `hbbr` 服务块并设置不同的 `RD_RELAY_ID`（与 Console 设置中的主节点 ID 区分，参考下方 YAML 示例）。即使中继使用了与主节点相同的 ID，控制台仍会将其单独列为 `relay:<id>`（如 `relay:local`），既不会覆盖主节点显示，也不会将其会话混入主节点列表。
  - **地址格式兼容**：服务端 `1.1.0` 仅接受 WebSocket 地址（`ws://` 或 `wss://`）；`1.1.1` 及以上版本亦支持 `http://` 或 `https://`，程序会自动转换为对应的 WebSocket 地址并补全 `/v1/control` 路径，两种格式均受支持。

两个服务都明确将 `working_dir` 和 `HOME` 设为了 `/data`，这样密钥、数据库、黑白名单以及放在 `HOME` 目录下的配置（如 `.config`）都会保存在各自的宿主机挂载目录里。只设置 `RD_MANAGEMENT_DIR` 并不会改变密钥和节点数据库的存放位置。

| 服务 | 宿主机挂载目录 | 容器路径 | 保存的文件 | 端口说明 |
| :--- | :--- | :--- | :--- | :--- |
| **`hbbs`** | `./data/server` | `/data` | `id_ed25519`、`id_ed25519.pub`、`db_v2.sqlite3`、`management/` JSON、`.config` | `21115`、`21116`（TCP/UDP）、`21118`（TCP）；管理端口 `21120` 仅在 Compose 内网监听，不对外暴露 |
| **`hbbr`** | `./data/server-relay` | `/data` | `blacklist.txt`、`blocklist.txt`、`.management/` JSON、`.config` | `21117`、`21119`（TCP） |

### 可选：添加第二个 `hbbr` 中继节点

如需再接入一个中继节点（`relay-2`），可以在 `docker-compose.yml` 的 `services:` 下添加一个独立的 `hbbr-2` 服务，并分配不同的 `RD_RELAY_ID`、`RD_RELAY_ADDRESS` 和数据目录：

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
      # 同机部署示例（使用不冲突的宿主机端口 21127/21129）；
      # 如部署在独立中继服务器上，使用标准的 21117:21117 与 21119:21119 即可。
      RD_RELAY_ADDRESS: relay2.example.com:21127
    ports:
      - '21127:21117'
      - '21129:21119'
    volumes:
      - ./data/server-relay-2:/data
    networks:
      - rustdesk
```

- **同机运行**：使用不冲突的宿主机端口（例如 `21127:21117` 与 `21129:21119`），在防火墙放行对应端口，并将 `RD_RELAY_ADDRESS` 设为对应的对外端口。
- **独立中继主机**：沿用标准的 `21117:21117` 和 `21119:21119`，将 `RD_RELAY_ADDRESS` 设为 `<中继2域名或IP>:21117`。由于默认 `docker-compose.yml` 未将 `hbbs` 的 `21120` 端口映射到宿主机，跨主机接入前需先仅在受信任的私网/VPN 网卡暴露 `21120`（例如 `10.0.0.10:21120:21120`）或通过带访问限制的 TLS 反向代理转发，再配置 `RD_HBBS_API_URL`（私网 `ws://...` 或 `wss://...`），切勿将 `21120` 暴露给不受信任的网络。

启动新中继后，在 **服务器管理** 页面确认 `relay-2` 已在线：

```bash
docker compose up -d hbbr-2
docker compose logs --tail 50 hbbr-2
```

---

## 迁移现有的 server profile 部署

早期的 Compose 配置虽然挂载了 `/data`，但旧版镜像把 `/root` 当成了工作目录和 `HOME`。在这类旧部署中，密钥（`id_ed25519`、`id_ed25519.pub`）、节点数据库（`db_v2.sqlite3`）和中继本地文件很可能还留在旧容器内部目录里，而不是宿主机挂载目录中。

> [!CAUTION]
> **重建容器前必须先完成备份。** 请在维护窗口内操作，将旧容器内的文件完整导出前，**切勿**执行 `up`、`down`、`rm`、镜像升级或 `docker container prune`——直接重建可能导致服务器密钥与设备注册记录永久丢失。全部核对通过前请保留旧容器与旧镜像。备份包含私钥、数据库与容器凭据，请妥善保密。

以下步骤适用于默认旧布局。若曾自定义过 `DB_URL`、`RD_MANAGEMENT_DIR`、`working_dir`、`HOME`、启动参数或挂载路径，请先检查现有容器再按实际情况调整路径。

<details>
<summary>展开完整三步迁移步骤（旧容器备份、Python 恢复校验脚本与检查清单）</summary>

请在部署目录下使用 POSIX Shell、Docker Compose 和 Python 3 执行以下命令，当前账号需要能读取数据目录并写入现有的宿主机挂载目录。

#### 第一步：记录容器 ID、停止服务并同时备份 `/root` 和 `/data`

停止 `hbbs` 和 `hbbr` 但不要删除容器，把**旧容器内部的 `/root` 目录和现有 `/data` 宿主机挂载目录**一起备份到私密目录中。停止后的 SQLite 数据库必须连同所有 `-wal`、`-shm` 或 `-journal` 文件一起复制：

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

#### 第二步：将服务端文件复制至宿主机挂载目录

以下脚本在复制前会先检查**所有**目标路径，遇到符号链接或同名既有文件时直接停止，不会修改现有的 `hbbs` `management` 目录，复制完成后还会校验密钥的 SHA-256 哈希与 SQLite 数据完整性。

如脚本提示文件冲突，请保留两份备份，人工比对密钥与数据库后再确定保留版本。切勿直接覆盖密钥对、手动合并数据库，或将 `hbbs` 的 `db_v2.sqlite3` 覆盖至 Console 自身的 `./data/rustdesk-console.db`。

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

即使复制成功，仍请保留完整备份。原有 `/data` 挂载目录中的管理 JSON 配置文件保持原样即可，切勿使用 `/root` 中的无关文件覆盖。如为自定义路径，请按实际配置单独恢复。

#### 第三步：核对新的 Compose 配置并重建 `hbbs` 与 `hbbr`

替换为新版 `docker-compose.yml` 后，确认两个服务的 `working_dir` 与 `HOME` 均解析为 `/data`，且 `hbbr` 的控制地址为 `ws://hbbs:21120/v1/control`。确认密钥与数据库校验通过后再重建这两个服务：

```sh
docker compose --profile server config
docker compose --profile server up -d --no-deps --force-recreate hbbs hbbr
docker compose --profile server logs --tail 100 hbbs hbbr
```

> [!WARNING]
> `docker compose config` 会明文输出环境变量中的密钥与令牌，仅限本地核对，切勿贴入公开 Issue。

结束维护前，请逐项核对：
- 当前公钥与备份一致；
- 原有 SQLite 节点记录完整保留；
- 中继 `relay-1` 正常显示在 **服务总览** 中，且配置可正常读取与保存；
- 原有封禁规则与自定义中继配置保持完整。

若旧容器已被提前删除，仅能通过既有备份恢复——重新生成的密钥对无法找回原服务端身份。

</details>

**与系统更新的关系**：在当前 Docker Compose 模板中，`updater` 直接通过 Docker Engine API 查找容器，不校验 Compose 文件内容。仅仍在使用旧版 `1.12.x` 三容器更新器的部署会校验整个 Compose 文件，替换其中的 `server` 配置可能触发 `CONFIGURATION_DRIFT` 报错，需先处理配置差异后再执行在线更新。无论使用何种版本，均请保留更新器的安装记录、任务日志、自定义配置与备份，切勿通过删除更新器状态文件强制触发更新。详见 [系统更新与恢复](system-update.zh-CN.md)。

---

## 权限与接口

所有接口都需要先通过 Console 的 JWT 登录认证。超级管理员默认有全部权限，也可以按需给其他角色分配以下**全局**权限：

| 权限 | 说明 |
| :--- | :--- |
| `servers.view` | 查看节点、服务状态、`hbbr` 会话和日志 |
| `servers.control` | 启动、停止、重启、应用配置 |
| `servers.config` | 读取和保存配置 |
| `servers.disconnect` | 断开正在进行的 `hbbr` 会话 |
| `servers.ban` | 读取、保存并同步封禁规则 |

下面其余四项权限都需要同时拥有 `servers.view` 才能生效。所有修改操作都会记入 Console 审计日志（记录操作者、目标节点和操作类型），不会记录具体的配置值和密钥。

| Console 接口 | 方法 |
| :--- | :--- |
| `/api/servers` | `GET` |
| `/api/servers/:node/sessions` | `GET` |
| `/api/servers/:node/sessions/:uuid` | `DELETE` |
| `/api/servers/:node/services/:service/logs?tail=200` | `GET` |
| `/api/servers/:node/services/:service/config` | `GET`, `PUT` |
| `/api/servers/:node/services/:service/:action` | `POST`（`start`、`stop`、`restart`、`apply`） |
| `/api/servers/:node/bans` | `GET`, `PUT` |

### 节点路由与服务操作

- **节点列表**：会把主节点（设置里填的节点 ID）和所有注册到 `hbbs` 的中继合并展示在一起。
- **同名中继处理**：如果某个中继的 ID 和主节点相同，它会单独显示为 `relay:<id>`，查看日志、改配置、重启和断会话都会发给该中继。为了兼容旧版前端，发给主节点 ID 的 `hbbr` 请求也会自动转给这个中继。
- **启停与重启**：当前部署方式不支持通过接口执行 `start` 与 `stop`。`restart` 会让服务进程正常退出，由 Docker 或系统守护进程重新启动；`apply` 仅在存在待生效配置（`pending_restart`）时触发重启。

> [!IMPORTANT]
> **移除“注册列表”标签页的升级说明**：请先于（或同步于）后端升级，部署已移除 **注册列表（Registrations）** 标签页的 `rustdesk-console-web`。若仅升级后端而未同步升级前端，旧页面将继续请求已下线的 `GET /api/servers/:node/peers` 接口并返回 `404`。该问题仅影响旧前端页面，不影响基于心跳的设备列表及 `hbbs` 内部注册表。

---

## 配置生效方式

配置说明文件（`rustdesk-server/management-schema.json`）将各配置项分为 `dynamic` 与 `restart_required` 两类：

- **`dynamic` 配置项**：通过 `PUT /v1/config` 保存后立即生效。
- **`restart_required` 配置项**：保存后写入文件，下次重启时生效；重启前接口返回 `pending_restart` 提示。
- **请求格式**：`PUT config` 接收扁平字符串键值对，例如 `{ "values": { "port": "21116", "relay-servers": "host:21117" } }`；未传入的字段沿用启动参数或环境变量默认值。
- **密钥脱敏保护**：界面中显示为 `__REDACTED__` 的密钥若原样提交，将保留已保存的密钥值（未覆盖时沿用部署密钥）；仅主动清空字段才会清除密钥。私钥生成与更换不可在 Console 中操作。
- **需通过 Compose 修改的项目**：监听地址、数据库设置与连接凭据属于部署参数，请直接在 `docker-compose.yml` 或 `.env` 中修改，切勿在运行时配置表单中更改。执行 `restart` 会中断被重启服务上的现有连接。

---

## 设备状态、会话与封禁

### 统一设备列表与在线排查

Console 设备列表为唯一设备清单，由客户端定时发送的 API 心跳（`POST /api/heartbeat`）维护，在线状态以心跳时间为准。服务器管理页不再将 `hbbs` 节点注册表作为第二份设备列表——`hbbs` 注册记录仅为临时状态（采用独立通信通道，30 秒超时），与 Console 设备列表存在差异属正常现象（例如客户端仅配置了 ID 服务器而未配置 API 服务器）。此外，仅 Console 设备列表支持分组、策略与归属管理。

Console 仍会结合 `hbbs` 注册状态提供补充与排查信息，而不改变设备列表本身的在线判定规则：

- **自动补全 IP**：设备列表从匹配的 `hbbs` `GET /v1/peers` 记录中回填原为空值的 `info.ip`。
- **异常汇总（`diagnostics`）**：全局设备列表附带三类状态差异统计：
  1. 在 `hbbs` 在线但无 Console 心跳的设备；
  2. 在 Console 在线但未在 `hbbs` 注册的设备；
  3. 在 `hbbs` 在线但 Console 设备列表中无对应记录的 ID。
- **单设备 `presence` 信息**：附带 `hbbs` 地址、注册时长、封禁标记及对应异常代码。此类字段仅供排查参考——`is_online`、分组、策略与归属权仍以心跳为准，已在 Console 中禁用的设备不出现在 `hbbs` 中属正常现象。

**升级前核对**：可对比 `GET /api/peers`（Console 心跳列表）与 `hbbs` `GET /v1/peers` 的 ID 集合。两端一致表明下线的“注册列表”页原本便无额外设备；若存在差异，通常系客户端仅连接 `hbbs` 而未配置 Console API，或临时注册刚过期。切勿为追求两端一致而手动删除 `hbbs` 记录——ID 释放、封禁与中继路由均依赖此注册表。

### 实时事件与活跃中继会话

- **实时同步与内部注册表**：Console 订阅 `hbbs` 的 `/v1/events` SSE 事件流（断线后自动退避重连），实时获取中继状态与会话变化；若事件流长时间无更新，将自动回退为 HTTP 接口拉取。`hbbs` 快照保留原始 ID 与 base64 编码的设备 UUID 字节。`hbbs` 注册表仍在底层发挥作用：删除设备时调用 `DELETE /v1/peers/:id` 释放 ID，封禁规则亦按 ID 或 IP 拒绝注册。
- **活跃中继会话**：`hbbr` 上报成对的活跃会话，包含 `UUID`、客户端上报的目标 ID、双方地址、传输协议、开始时间与双向总流量（字节）。此 `UUID` 仅为中继会话内部编号，并非 Console 设备 UUID 或数字心跳连接 ID。删除会话时，请求会转发至对应中继并返回 `closing`，待两端连接均断开后条目自动移除。

### 封禁规则与同步

更新封禁规则时传入 `{ "device_ids": ["123456"], "ips": ["192.0.2.1"] }`：

- **保存与同步到中继**：在 Console 修改封禁名单后，会整体更新到 `hbbs`，再由 `hbbs` 保存到本地并同步给所有已连接的中继（每次修改或有新中继上线时都会同步）。规则存在服务端本地，重启后依然生效，即使 Console 临时离线也不会清空。
- **设备 ID 封禁**：阻止被封禁的 ID 注册或作为目标被连接。注意中继请求里的 ID 由客户端自行上报，并不是经过身份认证的可靠标识。
- **IP 封禁**：同时检查中继连接的两端地址，统一处理 IPv4 映射地址，并拦截发往 `hbbs` 的请求。
- **正在进行的连接**：命中新规则的活跃中继会话会被立刻断开。已经建立的 P2P 直连不经过 `hbbr`，仍通过 Console 的客户端心跳断开机制处理。

---

## 只读 TCP 信息

### 网络设置卡片

只读的 **网络设置** 卡片显示在 **服务总览** 最下方，需要 `servers.view` 权限：

- **查看范围**：主节点读取 Console 运行环境能看到的网络配置；中继节点会通过同一接口提示无法读取。每项数值紧跟在标签的冒号后面显示。
- **平台差异**：Linux 展示当前网络命名空间配置与已注册的拥塞控制算法；Windows 逐项列出当前网络模板。如因系统策略、权限不足或环境限制无法读取数据，将直接返回具体原因。

### 展开后的帧诊断

展开后的帧诊断针对当前登录用户本人的实时远程桌面会话，展示**入口发送端（entry sender）**与**中继发送端（relay sender）**的实时套接字信息，结果取自实际连接而非系统默认配置：

- **入口发送端**：直接面向浏览器的最终发送端（位于反向代理后的内部网关套接字不替代展示）。
- **中继发送端**：反转上游连接五元组后，若匹配到已注册的中继会话，则从 `hbbr` 会话状态中读取信息。
- **依赖与回退**：读取连接状态要求发送端网络命名空间中存在 `ss` 命令。缺少工具、命名空间不可读、NAT 改写地址端口，或受代理/系统限制无法读取时，均显示 **无法识别（Unable to identify）** 并附带具体原因。
- **无需额外权限**：无需额外安装服务、容器或宿主机挂载，亦无需提权；普通网页用户仅可查看本人会话诊断，不会获得服务器管理权限。

两处界面都自带五种语言的说明弹窗，方便查看观测对象、部署形态、读取范围、失败原因和常见拥塞控制算法对比。这些信息全部为只读展示，不会修改 TCP 参数、画面清晰度或帧率限制。

---

## CI 验证

三个仓库的 CI 覆盖构建、类型检查、Lint 和回归测试：Console CI 运行后端和网络测试；Web CI 负责前端构建以及服务器 API 与权限测试；Server CI 检查所有构建目标、测试管理接口并构建官方服务端镜像。

Console 的 `server` profile 集成测试会在 Node 24 和 Linux Docker 环境下执行 `node --test test/server-profile/compose.integration.mjs`：

- **测试内容**：在隔离环境里解析真实的 Compose 文件，检查双服务布局，并在临时宿主机目录和随机本机端口上单独启动 `hbbs`/`hbbr`。覆盖真实中继注册、代理配置读写、匿名请求拦截、原生 UDP 公钥注册、SQLite 完整性与节点记录检查、封禁规则同步到中继，以及重建容器后密钥、配置和名单是否完好保留。
- **覆盖范围说明**：测试会记录拉取到的镜像版本，遇到 Docker 或镜像不可用时会直接失败。它不会启动 Console 本身，`HOME` 目录配置保留是用测试文件验证的，不包含完整桌面客户端握手或 Console 前端界面测试。联合发版前仍需把 Console 和 `hbbs`/`hbbr` 放在一起实际联调。

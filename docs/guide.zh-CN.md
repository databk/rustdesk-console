# RustDesk Console 中文运维手册

[English](guide.md) · **简体中文**

[项目首页](../README.zh-CN.md)

> [!NOTE]
> 本手册面向中文自托管运维人员，覆盖部署选型、配置字典、首次初始化、日常管理、集成 `hbbs`/`hbbr` 管理、网页远控、系统更新、备份恢复、反向代理与常见问题排查。
> 项目概览与快速开始请见 [README.zh-CN.md](../README.zh-CN.md) 或 [README.md](../README.md)。如本手册与专题文档或实际代码存在差异，请以专题文档和最新代码为准，欢迎提交 Issue 或 PR 指正。

## 目录

- [部署方式详解](#部署方式详解)
  - [方式一：一键安装脚本（Linux / macOS，推荐）](#方式一一键安装脚本linux--macos推荐)
  - [方式二：Docker Compose（手动部署）](#方式二docker-compose手动部署)
  - [方式三：系统安装包（Debian / 群晖 DSM 7 / 飞牛 fnOS）](#方式三系统安装包debian--群晖-dsm-7--飞牛-fnos)
  - [方式四：Docker CLI](#方式四docker-cli)
  - [方式五：预编译二进制与 Linux systemd 安装器](#方式五预编译二进制与-linux-systemd-安装器)
  - [方式六：OpenWrt 原生 APK 与 LuCI](#方式六openwrt-原生-apk-与-luci)
  - [方式七：从源码构建](#方式七从源码构建)
- [环境变量完整说明](#环境变量完整说明)
- [首次登录与初始化](#首次登录与初始化)
- [界面菜单对照](#界面菜单对照)
- [日常使用与管理](#日常使用与管理)
- [集成 hbbs / hbbr 服务器管理](#集成-hbbs--hbbr-服务器管理)
- [网页远控（Web 客户端）](#网页远控web-客户端)
- [自定义客户端构建（GitHub Actions）](#自定义客户端构建github-actions)
- [系统更新](#系统更新)
- [数据备份、恢复与数据库迁移](#数据备份恢复与数据库迁移)
- [反向代理与 HTTPS](#反向代理与-https)
- [常见问题](#常见问题)
- [目录与卷布局](#目录与卷布局)
- [相关专题文档](#相关专题文档)

---

## 部署方式详解

| 方式 | 适用场景 | 支持数据库 | 界面内一键更新 |
| :--- | :--- | :--- | :--- |
| **一键安装脚本（`install.sh`）** | Linux / macOS 快速配置与日常维护（Docker Compose 或 systemd） | SQLite / MySQL / MariaDB | ✅ 支持 |
| **Docker Compose（手动）** | 生产环境首选，Linux Docker 主机 | SQLite / MySQL / MariaDB | ✅ 支持（按需启用 `updater` profile） |
| **系统安装包（Debian / 群晖 / 飞牛）** | Debian/Armbian `.deb`、群晖 DSM 7.2+ `.spk`、飞牛 fnOS `.fpk` | SQLite / MySQL / MariaDB | ❌ 安装包升级 |
| **预编译二进制 + `install-linux.sh`** | 全新 Linux + systemd 主机，不依赖 Docker | SQLite / MySQL / MariaDB | ✅ 支持 |
| **Docker CLI 手动运行** | 临时测试、已有自定义编排 | SQLite / MySQL / MariaDB | ❌ 手动更新 |
| **独立 SEA 二进制** | Linux（glibc/musl）、Windows x64、macOS（Intel / Apple Silicon） | SQLite / MySQL / MariaDB | ❌ 手动更新 |
| **OpenWrt 原生 APK + LuCI** | OpenWrt 25.12+ 软路由（`x86_64` / `aarch64_generic`） | SQLite | ❌ 包管理器更新 |
| **源码运行** | 开发、调试与二次开发 | SQLite / MySQL / MariaDB | ❌ 手动更新 |

> [!TIP]
> “界面内一键更新”指管理员在 **系统更新**（System update）页面手动发起的一键更新：校验官方稳定版清单与镜像 SHA-256 摘要、自动备份并执行迁移、失败自动回滚；应用启动时从不自动升级。

### 方式一：一键安装脚本（Linux / macOS，推荐）

仓库根目录的 [`install.sh`](../install.sh) 支持 `x86_64`（`amd64`）与 `arm64`（`aarch64`）的 Linux 及 macOS（Docker Desktop）主机：

- **交互式配置界面**：支持中英文实时切换、方向键选择与直接修改、右侧选项说明与底部预览栏，可选择 **Docker Compose** 或 **Linux systemd** 部署模式。
- **已有实例管理**：在已部署主机上重复运行脚本时，自动检测现有部署并比较当前版本与最新稳定版，支持升级（不改动手动修改过的 `.env`）、查看状态与日志、重启、续装或清理未完成残留、以及两级安全卸载（默认保留 `.env` 与数据，彻底删除需输入 `DELETE` 确认）。
- **命令行无交互模式**：配合 `--yes`、`--dry-run` 及各项参数可用于自动化部署。

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
```

**macOS（Docker Desktop）**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

先下载再以命令行参数无交互运行（完整参数可执行 `sh install.sh --help` 查看）：

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh -o install.sh
sudo sh install.sh --yes --registry acr --profiles server,updater \
  --relay-address relay.example.com:21117
```

> [!TIP]
> **端口放行与代理说明**：安装完成后，请确保防火墙 / 安全组放行 `21114` 端口（开启 `server` 时另需放行 `21115-21119` TCP 与 `21116` UDP），随后访问 `http://<服务器IP>:21114` 完成首次管理员初始化；公网长期使用建议前置 HTTPS 反向代理。如经由 `sudo` 使用代理，请改用 `sudo --preserve-env=HTTPS_PROXY,HTTP_PROXY,NO_PROXY sh`；传给脚本的数据库密码或 GitHub Token 需通过 `DB_PASSWORD` / `CONSOLE_GITHUB_TOKEN` 环境变量传递。

---

### 方式二：Docker Compose（手动部署）

#### 1. 准备文件

创建目录并下载配置文件（也可以手动将 [`docker-compose.yml`](../docker-compose.yml) 与 [`.env.example`](../.env.example) 下载到同一目录，并复制生成 `.env`）：

```bash
mkdir -p /opt/rustdesk-console && cd /opt/rustdesk-console
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
cp .env.example .env
```

#### 2. 配置 `.env`

取消注释并填写必需的会话签名密钥：

```dotenv
# 随机生成，例如：openssl rand -hex 32
JWT_SECRET=请替换为足够长的随机字符串
```

> [!TIP]
> 启动后确保防火墙 / 安全组放行 `21114` 端口，尽快访问 `http://<服务器IP>:21114` 完成 `/setup` 管理员初始化；公网长期访问建议前置 HTTPS 反向代理。

#### 3. 启动

```bash
docker compose up -d
```

默认启动 2 个容器（`rustdesk-console` 后端与 `rustdesk-console-web` 前端），启动后访问：

```text
http://服务器IP:21114
```

首次访问自动跳转至 `/setup`，填写用户名、密码等信息即可创建超级管理员。默认模式下使用 `docker compose pull && docker compose up -d` 手动更新（控制台右上角仍会提示新版本与更新日志）。

<details>
<summary>按需启用：界面一键更新（<code>updater</code> profile）</summary>

在 `.env` 中加入：

```dotenv
COMPOSE_PROFILES=updater
```

重新执行 `docker compose up -d` 会额外启动独立的 `updater` 容器。

> [!WARNING]
> **关于 `/var/run/docker.sock`**：启用 `updater` 后，`updater` 及其执行更新时的临时任务容器会挂载宿主机 `/var/run/docker.sock` 以调用 Docker Engine API 拉取镜像并重建容器（对外提供服务的业务 API 容器始终不挂载该 socket）。挂载 Docker socket 意味着具备宿主机容器管理权限（即使未启用 `privileged`）；请妥善保护部署目录、`.env` 和管理员凭据，若环境禁止容器访问 Docker socket，请保持 `updater` 关闭并改用手动更新。

常用可选参数：

- `SYSTEM_UPDATE_BACKUP_RETENTION=3`：自动保留的已完成更新备份数量（默认 `3`，设为 `0` 或 `unlimited` 关闭自动清理）。
- `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`：使用 MySQL / MariaDB 时需显式开启，确认该 schema 专用于本应用。

完整规则与灾难恢复见[系统更新](#系统更新)及 [系统更新与恢复](system-update.zh-CN.md)。

</details>

<details>
<summary>按需启用：配套 RustDesk 服务端（<code>server</code> profile — <code>databk/rustdesk-server</code>）</summary>

`server` profile 启动本项目配套维护的 [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) 镜像（包含内置 `/v1` 管理 API 与网页远控 P2P 模式支持的 `hbbs` 和 `hbbr`），与标准 RustDesk 客户端协议完全兼容。

在 `.env` 中加入以下配置（如需同时开启界面一键更新，改为 `COMPOSE_PROFILES=server,updater`）：

```dotenv
COMPOSE_PROFILES=server
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=请替换为至少32位随机字符串
```

执行 `docker compose up -d` 后，登录 Console 进入 **设置 → 服务器管理连接**，填写管理地址 `http://hbbs:21120` 与相同的 `SERVER_MANAGEMENT_TOKEN` 即可。详细端口与配置说明见[集成 hbbs / hbbr 服务器管理](#集成-hbbs--hbbr-服务器管理)。

</details>

<details>
<summary>按需配置：切换官方镜像源（阿里云 ACR / GHCR）与代理</summary>

在 `.env` 中设置 `CONSOLE_IMAGE_REGISTRY`（仓库主机名，不带末尾斜杠，默认 `docker.io`），统一切换 `rustdesk-console`、`rustdesk-console-web` 和 `updater` 的镜像源（均支持 `linux/amd64` 与 `linux/arm64`）：

```dotenv
# Docker Hub（默认）：docker.io
# GitHub Container Registry：ghcr.io
# 阿里云 ACR（国内推荐）：crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
```

直连 GitHub 受限时（仅启用 `updater` 需要）：

```dotenv
# 仅用于 updater 拉取 GitHub 更新清单（约 2 KB），镜像本体仍由宿主机 Docker 从上方镜像源拉取
HTTPS_PROXY=http://192.168.1.2:7890
NO_PROXY=localhost,127.0.0.1
# 共享出口易触发 GitHub API 60 次/小时限流时，可填写只读 Token 提升至 5,000 次/小时
# GITHUB_TOKEN=
```

修改 `.env` 后重新执行 `docker compose up -d` 生效。

</details>

<details>
<summary>从旧版 1.12.x Compose 模板迁移</summary>

如果此前使用的是带 `docker-compose.override.yml` 的旧版三容器模板，切换至新版 `docker-compose.yml` 时请按[迁移步骤](system-update.zh-CN.md#现有的-3-容器-compose-部署112x)移除残留的 `docker-compose.override.yml`，否则 Compose 会继续加载旧的镜像摘要锁定文件，导致手动更新不生效或预检报 `DEPLOYMENT_IMAGE_PINNED`。

</details>

#### 4. 生产环境注意事项

- 切勿将未加密的 `21114` 端口直接暴露至公网，请前置 HTTPS 反向代理。
- 妥善保护 `.env`、`data/` 与恢复快照。
- 后端业务进程以 UID/GID `1000` 运行，`data/` 需要对该账号可写。

---

### 方式三：系统安装包（Debian / 群晖 DSM 7 / 飞牛 fnOS）

项目在 [Releases](https://github.com/databk/rustdesk-console/releases) 的 `packages-*` 标签下发布独立 Console 安装包（包含后端与官方前端，**不含** `hbbs`/`hbbr`，统一监听 `21114` 端口），并附带 `SHA256SUMS`：

- **Debian / iNextOS / Armbian（`.deb`）**：支持 `amd64` / `arm64`（glibc 2.36+），自动创建 `rustdesk-console` 账号、systemd 服务与 `/etc/rustdesk-console/backend.env`，启动前自动执行数据库迁移。
- **群晖 Synology DSM 7.2+（`.spk`）**：支持 `x86_64` / `armv8`，需先在套件中心安装并启用 `Node.js_v26`，在 DSM 桌面自动注册入口及防火墙端口配置。
- **飞牛 fnOS 原生版与 Docker 版（`.fpk`）**：原生版支持 `x86` / `arm` 且无需 Node.js；Docker 版为通用包，启动时自动拉取固定摘要的官方镜像（两者均为未签名包，仅限手动安装）。

下载校验和后以 Debian 为例直接安装：

```bash
sha256sum --ignore-missing -c SHA256SUMS
sudo apt install ./rustdesk-console_<版本>_amd64.deb
sudo systemctl status rustdesk-console
```

各平台详细路径、升级行为与本地构建命令见 [独立系统安装包（Debian / 群晖 / 飞牛）](../packaging/README.zh-CN.md)。

---

### 方式四：Docker CLI

适合快速验证，不支持界面一键更新，后续需手动更新镜像：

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

镜像同时发布在 Docker Hub（`databk/rustdesk-console`）、GHCR（`ghcr.io/databk/rustdesk-console`）和阿里云 ACR（`crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com/databk/rustdesk-console`），支持 `linux/amd64` 与 `linux/arm64`。

---

### 方式五：预编译二进制与 Linux systemd 安装器

每次发布均提供 SEA（Single Executable Application）压缩包，无需预先安装 Node.js：

- **Linux**：x64 / arm64（分别提供 glibc 与 musl 版本）
- **Windows**：x64
- **macOS**：x64 / arm64

从 [Releases](https://github.com/databk/rustdesk-console/releases) 下载对应包并核对 SHA-256；解压后请保留完整目录（包含原生模块与模板）。

**全新 Linux + systemd 主机**可直接通过 `install.sh --mode systemd` 一键安装，或在解压后的目录内手动执行内置安装器，一并安装后端、前端、依赖工具与更新服务：

```bash
sudo ./deployment/install-linux.sh
```

可选参数：

```bash
sudo ./deployment/install-linux.sh \
  --backend-tag <后端版本> \
  --web-tag <前端版本> \
  --config <初始配置文件>
```

安装完成后打开 `http://<主机>:21114/setup` 创建超级管理员。安装器要求全新主机布局，已存在的数据、配置、服务文件或 release 链接会被拒绝。详情见 [标准 Linux 安装](system-update.zh-CN.md#标准-linux-安装)。

直接运行可执行文件、Windows/macOS 需使用手动更新，启动前先执行迁移并做好备份：

```bash
./rustdesk-console migrate
```

---

### 方式六：OpenWrt 原生 APK 与 LuCI

仓库提供基于 OpenWrt 25.12+ APK 包体系的原生打包定义，包含：

- `rustdesk-console`：Console 后端、私有 Node 运行时与原生 Web 前端，由 `procd` 守护并通过 `UCI` 管理配置；数据默认持久化在 `/srv/rustdesk-console`（非 `/tmp`）。
- `luci-app-rustdesk-console`：在 LuCI 菜单新增 **服务 → RustDesk Console** 配置页，支持简体中文（`zh_Hans`）、英文、西语、法语、葡语、俄语等多语言。

已验证目标包括 OpenWrt `25.12.6 / x86_64`（实体虚拟机全流程验证）与 `25.12.6 / aarch64_generic`（QEMU 完整内核启动、重启持久化验证）；Nightly 构建流已自动产出 OpenWrt APK 包（正式稳定版自动发布与 IPK 尚未包含）。

完整构建、安装、UCI 配置与首次 `/setup` 初始化步骤见 [OpenWrt 原生安装包说明](../openwrt/README.zh-CN.md)。

---

### 方式七：从源码构建

要求：Node.js ≥ 20.0.0，npm ≥ 9.0.0。

```bash
git clone https://github.com/databk/rustdesk-console.git
cd rustdesk-console
npm install
cp .env.example .env
# 编辑 .env，设置随机 JWT_SECRET（如 openssl rand -hex 32）
npm run build
node dist/main.js migrate
npm run start:prod
```

以上命令仅启动后端 API 服务；如需同时提供 Web 管理界面，请前置部署 [`rustdesk-console-web`](https://github.com/databk/rustdesk-console-web)，或在 `.env` 中将 `PUBLIC_DIR` 指向已构建的前端静态文件目录。

常用开发命令：

| 命令 | 作用 |
| :--- | :--- |
| `npm run start:dev` | 监听文件变化启动开发服务 |
| `npm run lint` | 运行 ESLint（自动修复） |
| `npm run format` | 运行 Prettier 格式化 |
| `npm test` | 单元测试 |
| `npm run test:cov` | 带覆盖率的测试 |
| `npm run test:e2e` | 端到端测试 |
| `npm run build` | 生产构建 |
| `npm run db:migrate` | 构建并执行数据库迁移 |
| `npm run db:show` | 查看未执行的迁移 |

---

## 环境变量完整说明

完整注释模板见 [`.env.example`](../.env.example)。

### 基础配置

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `3000` | 后端监听端口 |
| `JWT_SECRET` | 无（生产必填） | JWT 签名密钥，泄漏后需立即更换并使全部会话失效 |
| `LOG_LEVEL` | `log` | 最低日志级别：`verbose`、`debug`、`log`（别名 `info`）、`warn`（别名 `warning`）、`error`、`fatal`；排障可临时设 `debug`。见 [日志文档](logging.zh-CN.md) |
| `DB_LOG` | `errors` | 数据库日志模式：`off`（关闭）、`errors`（失败与慢查询）、`queries`（记录全部 SQL，需同时设 `LOG_LEVEL=debug`） |
| `DB_SLOW_QUERY_MS` | `1000` | 慢查询阈值（毫秒），设为 `0` 禁用 |
| `TRUSTED_PROXY` | `false`（Compose 为 `true`） | 是否信任反向代理转发的 `X-Forwarded-For`（取最右侧地址）。仅当所有请求均经受信任代理进入时开启，防止伪造来源 IP |
| `DATA_DIR` | `./data` | 数据目录，存放 SQLite 数据库、头像、自定义客户端构建产物等业务文件 |
| `PUBLIC_DIR` | 未设置 | 可选，指向已构建的 Web 前端静态资源目录（含 `index.html` 与 `assets`）。设置后后端与 `/api` 同源托管前端页面，`/api` 请求不受静态路由影响 |

> [!NOTE]
> **Windows 克隆机隔离**已改为在管理界面 **设置 → 常规设置 → 设备克隆隔离**（或 `PUT /api/settings/general`）动态管理，无需设置环境变量，多副本共享数据库时自动在 60 秒内生效。详见 [设备克隆隔离](clone-isolation.zh-CN.md)。

### 数据库

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `DB_TYPE` | `sqlite` | `sqlite`、`mysql` 或 `mariadb` |
| `DB_HOST` | `localhost` | MySQL / MariaDB 主机 |
| `DB_PORT` | `3306` | MySQL / MariaDB 端口 |
| `DB_USERNAME` | `root` | 用户名（Compose 默认 `rustdesk_console`） |
| `DB_PASSWORD` | 空 | 密码 |
| `DB_DATABASE` | `rustdesk_console` | 数据库名 |
| `DB_MIGRATE_ON_START` | `1` | Docker 启动时是否先执行数据库迁移 |

使用 MySQL / MariaDB 注意事项：

- MySQL 需 **8.0.13+**；MariaDB 需 **10.6+**（启用界面一键更新需 **10.11+ / 11.x**）且必须使用 `DB_TYPE=mariadb`（使用独立 TypeORM 方言，切勿填 `mysql`）。
- 启用界面一键更新时，必须显式设置 `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true` 确认该 schema 专用于本应用。
- 多副本部署时，先单独执行一次迁移，再为所有副本设置 `DB_MIGRATE_ON_START=0`。

### Compose、镜像源与更新器

| 变量 | 说明 |
| :--- | :--- |
| `COMPOSE_PROFILES` | 控制随 Console（后端 + 前端）一并启动的可选服务：<br>• 留空（默认）：仅 Console，手动更新，可对接已有 `hbbs`/`hbbr`<br>• `updater`：启用独立一键更新器（挂载 `/var/run/docker.sock`）<br>• `server`：启用配套 `databk/rustdesk-server`（`hbbs` + `hbbr`）<br>• `server,updater`：同时启用配套服务端与一键更新器 |
| `CONSOLE_IMAGE_REGISTRY` | Console 三个服务的官方镜像仓库主机名（不带末尾斜杠），默认 `docker.io`；可选 `ghcr.io` 或阿里云 ACR `crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com` |
| `RUSTDESK_RELAY_ADDRESS` | 对外公布给 RustDesk 客户端的中继地址（`host:port`，仅 `server` profile 必填） |
| `SERVER_MANAGEMENT_TOKEN` | Console 与 `databk/rustdesk-server` 之间的共享管理令牌，至少 32 位随机字符（仅 `server` profile 必填） |
| `HTTPS_PROXY` / `NO_PROXY` | 透传给 `updater` 及其临时更新 worker，用于在直连 GitHub 受限时拉取官方更新清单（约 2 KB）；`HTTP_PROXY`/`ALL_PROXY` 会被自动剥离，不影响内网健康检查或 ACR 镜像拉取 |
| `GITHUB_TOKEN` | 仅透传给 `updater` 并只发往 `api.github.com`（业务 API 容器启动时清除），将 GitHub API 限额从 60 次/小时提升至 5,000 次/小时 |
| `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA` | 确认 MySQL / MariaDB schema 专用于本应用（MySQL 自动更新必填 `true`） |
| `SYSTEM_UPDATE_BACKUP_RETENTION` | 自动保留的已完成更新备份数量，默认 `3`（设为 `0` 或 `unlimited` 关闭自动清理；活动任务与恢复材料永不自动清理） |
| `SYSTEM_UPDATE_BACKEND_CONTAINER` / `SYSTEM_UPDATE_WEB_CONTAINER` | 仅非 Compose 自定义 Docker 拓扑时用于显式指定后端/前端容器名 |
| `SYSTEM_UPDATE_INSTALLATION` / `SYSTEM_UPDATE_SOCKET` / `SYSTEM_UPDATE_MAINTENANCE_FILE` / `SYSTEM_UPDATE_SOCKET_GID` | 由标准部署自动生成的更新器内部路径与权限配置，常规部署请勿覆盖 |
| `SOURCE_COMMIT` | 官方构建注入的提交标识，生产环境请勿覆盖 |

---

## 首次登录与初始化

1. 浏览器访问 `http://服务器IP:21114`；数据库未初始化时自动跳转至 `/setup`。
2. 填写用户名、显示名称（可选）、邮箱（可选）和密码，创建首个超级管理员并自动登录。
3. 数据库已初始化后，`/api/setup` 会返回冲突，已有账号密码不受影响。
4. 登录后建议按需完成：
   - 配置 **SMTP**（邮箱验证与找回密码）；
   - 配置 **OIDC** 单点登录或 **LDAP / Active Directory**（支持多机故障转移、安全 TLS/mTLS 选项与管理员组映射）；
   - 在个人中心按需启用并排序 **多因素认证（MFA）**：统一协调 Passkey（WebAuthn）、TOTP 动态口令与邮箱验证，按用户自定义偏好顺序触发（支持浏览器自由切换与原生客户端自动择优，并内置防自锁校验）；
   - 创建**角色**、**用户组**与**设备组**，遵循最小权限原则，避免长期共用超级管理员账号。

> [!WARNING]
> 若 `/setup` 提示控制台已完成初始化，且已确认数据库中**确实不存在任何管理员（`isAdmin`）记录**（例如误删管理员记录），请先备份数据库，在重新初始化期间仅允许受信任客户端访问 `21114` 端口，然后删除 `system_settings` 表中 `key = 'setup.completedAt'` 的记录并刷新 `/setup`。若数据库中仍存在管理员记录，删除该标记不会重新开放 `/setup`；**切勿**通过删除该记录来重置已有管理员密码。

---

## 界面菜单对照

前端内置多语言（含简体中文与 English），可在登录页与右上角语言菜单切换：

| 中文界面 | 英文界面 | 说明 |
| :--- | :--- | :--- |
| 仪表盘 | Dashboard | 设备、连接、文件、告警与宿主机资源总览 |
| 设备管理 | Devices | 设备列表、分组、策略、批量操作、已删除设备与恢复 |
| 地址簿 → 个人地址簿 | Address Books → Personal | 当前用户的个人地址簿 |
| 地址簿 → 共享地址簿 | Address Books → Shared | 按规则共享给用户/组的地址簿 |
| 用户管理 | Users | 用户管理、启禁用、安全设置、强制下线、所属用户组 |
| 审计日志 → 连接审计 | Audit Logs → Connection | 远程连接记录 |
| 审计日志 → 文件审计 | Audit Logs → File Transfer | 文件传输记录（支持导出 CSV） |
| 审计日志 → 告警审计 | Audit Logs → Alarm | 安全告警 |
| 审计日志 → 控制台审计 | Audit Logs → Console | 管理操作与网页远控会话审计（含请求 ID、IP、UA） |
| 角色管理 | Roles | 37 项细粒度权限与设备组范围授权 |
| 策略管理 | Strategies | 设备 / 用户 / 用户组策略配置 |
| 组管理 → 用户组 | Groups → User Groups | 用户分组 |
| 组管理 → 设备组 | Groups → Device Groups | 设备分组 |
| 设置 → 常规设置 | Settings → General Settings | 站点地址、水印、默认语言、JWT 有效期、审计留存天数、设备克隆隔离、WebAuthn |
| 设置 → SMTP 配置 | Settings → SMTP Configuration | 邮件服务与在线测试 |
| 设置 → OIDC 提供商 | Settings → OIDC Providers | 多提供商 OIDC 单点登录 |
| 设置 → LDAP 配置 | Settings → LDAP Configuration | LDAP / AD 目录接入 |
| 设置 → 网页远控 | Settings → Web Client | 浏览器远控网关、WebRTC P2P、ICE 与连通性探针 |
| 设置 → 服务器管理连接 | Settings → Server Management | `hbbs` / `hbbr` 连接配置 |
| 自定义客户端 | Custom Clients | GitHub Actions 定制客户端构建与下载 |
| 系统更新 | System Update | 界面一键更新与版本检查 |
| 个人中心 | Account | 个人资料、密码、统一排序 MFA（Passkey / TOTP / 邮箱） |

---

## 日常使用与管理

### 设备、克隆隔离与已删除设备恢复

- 客户端将 ID 服务器指向你的 `hbbs` 并配置 API 服务器指向 Console 后，通过心跳自动注册入库。
- 支持服务端排序、设备分组授权、批量操作与强制断开（强制断开依赖客户端在线与正常心跳）。
- **Windows 克隆机隔离**：当批量封装系统导致多台终端上报相同 `UUID`（如共享 `MachineGuid`）但 RustDesk 数字 ID 不同时，可在 **设置 → 常规设置** 开启**设备克隆隔离**，按 `(UUID, RustDesk ID)` 复合键区分设备，无需改注册表或重装客户端。详见 [设备克隆隔离](clone-isolation.zh-CN.md)。
- **已删除设备与一键恢复**：在 Console 删除设备时会向 `device_tombstones` 表写入删除记录，防止仍在线的客户端在下一次心跳时重新自动注册，并向其系统信息上报返回 `ID_DELETED` 避免客户端持续重试，同时联动 `hbbs` 执行封禁与 ID 释放。可在设备页工具栏 **已删除设备** 中一键恢复并解除封禁。详见 [已删除设备与恢复](device-tombstones.zh-CN.md)。

### 用户、用户组与 37 项细粒度 RBAC 角色

- 每个用户归属一个**用户组**；删除用户组时成员迁移至默认组并清理相关地址簿授权。用户组与设备组是两套独立概念。
- **角色**由 37 项后端定义权限组成，支持全局范围或**按设备组限定范围**（如 `devices.*`、`strategies.assign`、`web_client.*`）。除系统所有者外，普通用户必须显式授权。

### 地址簿与策略

- 个人地址簿仅本人可见；共享地址簿可授权给用户或用户组，支持彩色标签、备注、导入与回收站，始终受角色和设备组范围约束。
- 策略可按设备、用户、用户组分配，冲突时按优先级解析并通过心跳下发；离线设备将在下次心跳时生效。

### 审计与留存清理

- 连接、文件传输、安全告警、控制台操作四类审计分表/分流记录，控制台审计附带请求关联 ID、客户端 IP 与 User-Agent。
- 可在 **设置 → 常规设置** 中配置**审计留存天数**（`auditRetentionDays`），每日零点自动清理过期日志（设为 `0` 关闭清理）。

---

## 集成 hbbs / hbbr 服务器管理

本功能配套使用 [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) 镜像（兼容标准 RustDesk 客户端协议并内置 `/v1` 管理 API）。Console 通过 `hbbs` 的管理 API 集中管理节点状态、中继会话、实时日志、运行配置与封禁规则；`hbbr` 通过主动连接 hbbs 的 WebSocket 自动完成注册并由其代理，因此 Console 只需**一个 URL 和一个令牌**，无需在各节点安装额外服务，也不挂载 `docker.sock`。

### 启用 Compose `server` profile

在 `.env` 中配置并执行 `docker compose up -d`：

```dotenv
COMPOSE_PROFILES=server
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=至少32位随机字符串
```

额外启动两个容器：

- **hbbs**：启用管理 API（`RD_MANAGEMENT_BIND=0.0.0.0:21120`），密钥、`db_v2.sqlite3` 与管理数据持久化在 `./data/server`。
- **hbbr**：通过 `ws://hbbs:21120/v1/control` 注册，数据持久化在 `./data/server-relay`。

### 在 Console 中配置连接

进入 **设置 → 服务器管理连接**（Settings → Server Management）：

| 字段 | Compose 部署建议值 |
| :--- | :--- |
| 管理地址（hbbs URL） | `http://hbbs:21120` |
| 管理令牌 | 与 `.env` 中的 `SERVER_MANAGEMENT_TOKEN` 一致 |
| 节点 ID | 该 hbbs 节点的标识（请勿与中继 `RD_RELAY_ID` 重复） |
| 节点名称 | 界面展示名，可自定义 |

说明：

- 修改令牌后需同步更新 `.env`、执行 `docker compose --profile server up -d` 重建 `hbbs`/`hbbr` 容器，并更新控制台内保存的令牌。
- 服务端版本需包含管理 API（高于 `1.0.1`）。
- 设备列表统一以 Console 心跳记录为准，同时自动合并 `hbbs` 的 `GET /v1/peers` 补全缺失的设备 IP，并在设备列表返回在线状态差异诊断（`diagnostics`）以及只读 TCP 拥塞/套接字信息。

### 端口一览

| 端口 | 协议 | 用途 | 公网开放建议 |
| :--- | :--- | :--- | :--- |
| `21115` | TCP | NAT 类型测试 | 按需 |
| `21116` | TCP/UDP | ID 注册与心跳 | 是 |
| `21117` | TCP | 中继 | 是 |
| `21118` | TCP | WebSocket（ID） | 通常仅内网/反代 |
| `21119` | TCP | WebSocket（中继） | 通常仅内网/反代 |
| `21120` | TCP | `hbbs` 管理 API | **否**，仅 Compose 内网 |

> [!WARNING]
> 如从早期把 `/data` 挂载到容器但工作目录为 `/root` 的旧版 `server` profile 迁移，**切勿**直接执行 `up`/`down`/`rm` 或清理容器，否则可能永久丢失 `id_ed25519` 密钥与节点数据库。请严格按 [服务器管理文档 → 迁移已有 server profile](server-management.zh-CN.md#迁移现有的-server-profile-部署) 备份并迁移。

---

## 网页远控（Web 客户端）

网页远控由 Console 发放短期的一次性连接凭证，再经由 Console 内置的 WebSocket 网关（`/api/web-client/socket`）连接既有 `hbbs`/`hbbr`。远端密码、画面、聊天与文件内容均保持端到端加密，网关无法查看明文内容。

### 启用步骤

1. 超级管理员进入 **设置 → 网页远控**（Settings → Web Client）。
2. 填写 Console 后端连接 `hbbs`/`hbbr` 的 WebSocket 上游地址（同 Compose 网络填 `ws://hbbs:21118` 与 `ws://hbbr:21119`）以及服务器公钥（`id_ed25519.pub`）；允许的来源留空自动继承 **常规设置 → 站点前端地址**。
3. 点击内置**连通性探测**按钮验证 `hbbs`/`hbbr` 握手延迟与反向代理 `/api/web-client/socket` Upgrade 通路。
4. 按需为角色分配设备组或全局范围权限：
   - `web_client.connect`：发起网页远程桌面
   - `web_client.file_transfer`：使用网页文件传输通道（需同角色具备 `web_client.connect`）
   - `web_client.view_camera`：查看远端摄像头（需同角色具备 `web_client.connect`）
5. （可选）按需开启 **网页远控 P2P 模式（WebRTC 直连加速）**与自定义 **STUN/TURN ICE 服务器**：普通中继模式兼容原版开源 `hbbs`/`hbbr`，启用 P2P 模式则需搭配支持完整 WebRTC SDP 与双向 Trickle ICE 转发的 `hbbs`（即包含完整 Trickle ICE 修复的 `databk/rustdesk-server`，`hbbr` 无需改动）以及 RustDesk `1.5.0+` 被控端。开启后桌面会话会优先尝试 P2P 直连，服务端或被控端不支持以及直连失败时均自动回退到中继模式（经控制台转发）；文件通道与摄像头会话始终走中继模式。需注意：P2P 数据流量不经过 Console 网关，取消权限依赖浏览器每 15 秒轮询一次会话状态并主动断开；对网络层强制切断有严格合规要求时请保持关闭。
6. 确保外层反向代理正确转发 `/api/web-client/socket` 的 WebSocket Upgrade 并保留原始 `Origin`（无需对外公开 `/ws/id` 或 `/ws/relay`）。如需防止浏览器绕过 Console 直接连接服务端，请关闭 `21118`/`21119` 对公网的浏览器直连入口。

完整授权模型、安全边界与 Nginx 配置见 [网页远控权限、P2P 与审计说明](web-client-integration.zh-CN.md) 与 [网页远控网关部署](../deploy/web-client-gateway/README.zh-CN.md)。

---

## 自定义客户端构建（GitHub Actions）

Console 已全面切换为基于 **GitHub Actions** 的自定义客户端构建流水线（默认对接 [`databk/rustdesk-generator`](https://github.com/databk/rustdesk-generator)），替代早期的 Nexus 方案：

- **支持目标平台**：Windows（`x86_64` / `x86` / `aarch64`）、Linux（`x86_64` / `aarch64` / `armv7`）、macOS（`x86_64` / `aarch64`）、Android（`aarch64` / `armv7` / `x86_64` / `universal`）、iOS（`aarch64`）以及全平台（`all`）。
- **定制能力**：自定义应用名称与 Logo、预置密码/盐值、连接方向限制（仅呼入/仅呼出/双向）、隐藏或锁定安装/设置/账号/地址簿/TCP 监听、自定义下载文件名（`configName`）、Ed25519 签名以及后台自动同步 GitHub Actions 构建进度与产物。
- **配置入口**：管理员在 **自定义客户端** 设置页填写 GitHub Token 与目标构建仓库（默认 `databk/rustdesk-generator`）即可提交构建任务。

---

## 系统更新

管理员在 **系统更新**（System update）页面触发更新，更新器将前后端同步至兼容的官方稳定版对（已是目标版本的组件跳过）。

支持界面一键更新的部署方式：

- **Linux Docker**（Docker Engine API `1.41+`，在 `.env` 启用 `COMPOSE_PROFILES=updater`，兼容 Docker Compose、群晖 Container Manager、Portainer、fnOS；要求前后端及 `updater` 使用官方在线镜像源的 `:latest` 标签、固定宿主机端口且非 `--rm` 或 Swarm/K8s）
- **标准 Linux + systemd 安装**（`install-linux.sh`）

### 更新流程

1. 预检正在运行的容器/服务、持久化挂载、官方 manifest 与镜像 SHA-256 摘要；
2. 下载并校验目标版本；
3. 开启维护模式，阻断新的业务写入；
4. 备份数据库（SQLite 在线备份 API / MySQL 一致性导出）与 `DATA_DIR` 业务文件（不改动同机 `hbbs`/`hbbr` 数据）；
5. 切换版本并执行目标版本数据库迁移；
6. 健康检查通过后提交，失败则在可恢复前提下自动回滚。

> [!CAUTION]
> 若更新异常进入 `recovery_required` 状态，**切勿**手动删除锁文件、清理维护标记或强行替换数据。Linux 请运行 `sudo rustdesk-console-recover JOB_UUID`；Docker 请按 [系统更新与恢复](system-update.zh-CN.md) 使用同版本镜像挂载 `/data`、`updater-state`、`updater-ipc`、`updater-maintenance` 与 `/var/run/docker.sock`，传入 `-e SYSTEM_UPDATE_STATE_DIR=/var/lib/rustdesk-console-updater/state --system-update-mode=recover --job-id=JOB_UUID` 执行标准恢复。

---

## 数据备份、恢复与数据库迁移

### 备份

- **SQLite**（默认 `data/rustdesk-console.db`）：先停止后端写入，再完整复制 `DATA_DIR`（涵盖 `rustdesk-console.db`、可能存在的 `-wal`/`-shm`/`-journal` 文件以及头像、自定义客户端构建产物等业务文件）。若需在线备份，请使用 SQLite 在线备份 API，切勿直接复制正在写入的数据库文件。

  ```bash
  # Docker Compose 部署（在包含 docker-compose.yml 的目录下执行）
  docker compose stop rustdesk-console && { cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)"; cp_rc=$?; docker compose start rustdesk-console; start_rc=$?; test "$cp_rc" -eq 0 && test "$start_rc" -eq 0; }
  ```

  *（若启用了 `server` profile，`./data/server` 内还包含正在写入的 `hbbs` SQLite 数据库 `db_v2.sqlite3`；请在复制 `./data` 前一并停止 `hbbs`/`hbbr`（`docker compose --profile server stop`）并在备份后重启，或排除 `./data/server*` 并单独备份。）*

- **MySQL / MariaDB**：使用 `mysqldump` 导出 `rustdesk_console` 数据库的一致性快照（请将主机、用户名和库名替换为 `.env` 中的实际值），并同步备份 `DATA_DIR` 业务文件。

  ```bash
  mysqldump -h 127.0.0.1 -u rustdesk_console -p --single-transaction --routines --triggers rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
  cp -a ./data "./data-files-backup-$(date +%Y%m%d-%H%M%S)"
  ```

### 恢复与迁移

应用启动时若存在待执行迁移会拒绝启动，防止数据库结构不一致：

```bash
# 源码部署
node dist/main.js migrate
node dist/main.js show-migrations

# 独立可执行文件
./rustdesk-console migrate
./rustdesk-console show-migrations
```

手动部署恢复顺序：停止服务 → 恢复数据库与业务文件 → 执行 `migrate` → 用 `show-migrations` 确认无待执行迁移 → 启动服务。多副本共享 MySQL/MariaDB 时请单独执行一次迁移，并为所有副本设置 `DB_MIGRATE_ON_START=0`。详见 [数据库迁移指南](database-migrations.zh-CN.md)。

---

## 反向代理与 HTTPS

生产环境请使用 Nginx / Caddy / Traefik 在 `21114` 前终止 TLS，并满足：

- 强制 HTTPS，保留 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`；
- 转发 `/api/web-client/socket` 的 WebSocket Upgrade 且保持长连接超时；
- 不缓存 API 与 WebSocket；
- 不将 `21120` 管理端口暴露到公网。

Nginx 最小示例（请按实际域名与证书路径调整）：

```nginx
# 在 http 块中定义：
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

        # 网页远控 WebSocket 转发
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
    }
}
```

> [!TIP]
> Console Web 的 Docker Nginx 以及 **v1.8.1+** 官方原生前端二进制已内置 `/api/web-client/socket` 的 WebSocket Upgrade 转发；若仍使用低于 v1.8.1 的旧版原生前端二进制，需在外层代理将该路径直接转到 Console 后端并保留原始 `Origin`。

---

## 常见问题

### 1. 浏览器打不开 `21114`
- 检查 `docker compose ps` 中 `rustdesk-console-web` 状态是否为 `running`；
- 确认宿主机防火墙/云安全组已放行 `21114`；
- 查看 `docker compose logs rustdesk-console-web` 排查报错。

### 2. 登录提示用户名或密码错误
- 首次部署请先访问 `http://服务器IP:21114/setup` 创建超级管理员；
- 数据库已存在时，修改 `.env` 不会重置既有账号密码。

### 3. 设备列表为空或一直显示离线
- 确认客户端已将 ID 服务器指向你的 `hbbs`、API 服务器指向 Console；
- 检查 `21116`（TCP/UDP）是否放行；
- 确认设备未被禁用、不在 **已删除设备** 列表中，且当前角色拥有该设备组的 `devices.view` 权限。

### 4. 服务器管理保存失败或显示禁用
- Compose 部署请填内网地址 `http://hbbs:21120`（不要填公网地址）；
- 令牌须至少 32 位且与 `.env` 中 `SERVER_MANAGEMENT_TOKEN` 完全一致，修改后需执行 `docker compose --profile server up -d` 重建 `hbbs`/`hbbr` 容器并同步更新控制台中的令牌；
- 确认 `databk/rustdesk-server` 版本高于 `1.0.1`。

### 5. 中继节点不显示
- 检查 `hbbr` 是否能连通 `ws://hbbs:21120/v1/control`；
- 确认 `RD_RELAY_ID` 与主节点 ID 不冲突；
- 查看 `hbbs` 与 `hbbr` 容器日志。

### 6. 无法触发界面一键更新
- Docker 需启用 `COMPOSE_PROFILES=updater`（或 `server,updater`），且使用官方在线镜像源的 `:latest` 稳定版、固定宿主机端口、未启用 `--rm`（`:nightly`、离线环境、私有镜像仓库不支持在线自动更新）；
- 标准 Linux 部署需通过 `install-linux.sh` 安装，且不要改动 `/etc/rustdesk-console/` 下安装器记录的配置文件指纹；
- MySQL / MariaDB 需设置 `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`。

### 7. 升级后服务无法启动
- 多为存在待执行的数据库迁移；请先恢复备份，再按[数据库迁移](#数据备份恢复与数据库迁移)执行一次 `migrate`，切勿删除数据库或开启 `synchronize` 绕过。

### 8. 网页远控连接失败
- 必须使用 HTTPS（或本机安全上下文）并在允许来源中覆盖浏览器实际访问的完整 origin；
- 反向代理必须转发 `/api/web-client/socket` 的 WebSocket Upgrade；
- 用户角色必须具备对应设备组的 `web_client.connect`（文件传输另需 `web_client.file_transfer`，摄像头另需 `web_client.view_camera`）；
- 可在 **设置 → 网页远控** 使用内置连通性探针一键定位问题；多实例部署需配置会话亲和性。

### 9. 忘记管理员密码
- 已配置 SMTP 时请使用登录页的“忘记密码”；
- 未配置 SMTP 时，数据库中仅保存 bcrypt 哈希，无法反查原密码，需由运维管理员恢复备份或按运维流程处理，切勿直接删除 `data/` 导致全量数据丢失。

### 10. 如何切换中文界面
- 登录页与系统右上角菜单均提供语言切换，直接选择 **简体中文** 即可；请避免对令牌/密钥等表单页面使用浏览器整页机翻，以防误解字段含义。

---

## 目录与卷布局

### Docker Compose 部署

| 路径 / 卷 | 用途 |
| :--- | :--- |
| `data/` | SQLite 数据库、头像、自定义客户端构建产物等业务文件（UID/GID `1000`） |
| 卷 `updater-state`（`/var/lib/rustdesk-console-updater`） | 仅 `updater` 与更新任务容器挂载的 root 私有目录（`0700`），保存计划、任务日志与恢复备份 |
| 卷 `updater-ipc`（`/run/rustdesk-console-updater`） | 专用 Unix socket（`0660`，GID `1000`），后端容器只读挂载 |
| 卷 `updater-maintenance`（`/var/lib/rustdesk-console-maintenance`） | 维护模式标记文件（`maintenance.json`），后端容器只读挂载 |
| `data/server/` | `hbbs` 密钥、`db_v2.sqlite3` 与管理数据 |
| `data/server-relay/` | `hbbr` 数据与黑名单文件 |
| `.env` | 部署配置与密钥 |

### 标准 Linux systemd 安装

| 路径 | 用途 |
| :--- | :--- |
| `/opt/rustdesk-console/releases/` | 各版本发布包 |
| `/opt/rustdesk-console/current-*` | 当前版本软链接 |
| `/etc/rustdesk-console/` | 配置文件（`backend.env`，仅 root 可读写）与安装记录 |
| `/var/lib/rustdesk-console/` | 业务数据 |
| `/var/lib/rustdesk-console-updater/` | 更新日志、备份与任务状态 |
| `/var/lib/rustdesk-console-maintenance/` | 维护模式标记文件目录 |
| `/run/rustdesk-console-updater/` | 更新器 socket |

固定 systemd 服务单元：`rustdesk-console-backend.service`、`rustdesk-console-web.service`、`rustdesk-console-updater.service`、`rustdesk-console-update-job@.service`。

---

## 相关专题文档

| 文档 | 内容 |
| :--- | :--- |
| [项目首页（README.zh-CN.md）](../README.zh-CN.md) | 项目概览、架构图与快速开始 |
| [独立系统安装包（Debian / 群晖 / 飞牛）](../packaging/README.zh-CN.md) | `.deb`、`.spk`、`.fpk` 安装、版本规则与构建说明 |
| [服务器管理（hbbs / hbbr）](server-management.zh-CN.md) | 服务端架构、权限、配置生命周期与旧布局迁移 |
| [系统更新与恢复](system-update.zh-CN.md) | Docker / Linux systemd 一键更新、预检规则、备份与恢复 |
| [数据库迁移](database-migrations.zh-CN.md) | SQLite / MySQL 8 / MariaDB 10.6+ 迁移规范与多副本部署 |
| [克隆客户端隔离](clone-isolation.zh-CN.md) | Windows 克隆机重复 UUID 隔离机制 |
| [已删除设备与恢复](device-tombstones.zh-CN.md) | 已删除设备记录、`ID_DELETED` 响应与一键恢复 |
| [日志与排障](logging.zh-CN.md) | 日志级别、数据库慢查询日志与排障命令 |
| [用户组接口说明](user-groups-api.zh-CN.md) | 用户组 CRUD、成员迁移与地址簿授权 API |
| [网页远控权限、P2P 与审计说明](web-client-integration.zh-CN.md) | 网页远控 RBAC、WebRTC P2P 安全边界与审计说明 |
| [网页远控网关部署](../deploy/web-client-gateway/README.zh-CN.md) | Nginx WebSocket 配置与浏览器访问加固 |
| [OpenWrt 原生安装包](../openwrt/README.zh-CN.md) | OpenWrt 原生 APK 与 LuCI 构建安装指南 |
| [贡献指南](../CONTRIBUTING.md) | 开发环境、代码规范与 Conventional Commits |

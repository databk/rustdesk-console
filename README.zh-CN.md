<div align="center">

<a href="https://github.com/databk/rustdesk-console">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/header-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/header-light.svg" />
    <img src="docs/images/header-light.svg" alt="RustDesk Console" width="460" />
  </picture>
</a>

**面向 RustDesk 生态的自托管管理平台**

兼容标准 RustDesk 客户端协议，集中管理设备、用户、RBAC 权限、支持 WebRTC P2P 的网页远控、`hbbs`/`hbbr` 服务器与自定义客户端构建。

[![Release](https://img.shields.io/github/v/release/databk/rustdesk-console?style=flat-square&logo=github&color=2563eb)](https://github.com/databk/rustdesk-console/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/databk/rustdesk-console/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI)](https://github.com/databk/rustdesk-console/actions/workflows/ci.yml)
[![Docker Pulls](https://img.shields.io/docker/pulls/databk/rustdesk-console?style=flat-square&logo=docker&logoColor=white&color=0284c7)](https://hub.docker.com/r/databk/rustdesk-console)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-16a34a?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![License](https://img.shields.io/badge/License-AGPL--3.0-4f46e5?style=flat-square)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-Community-5865f2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/vrQSJfqpwD)

[English](README.md) · **简体中文**

[完整运维手册](docs/guide.zh-CN.md) · [Web 前端仓库](https://github.com/databk/rustdesk-console-web) · [发布页](https://github.com/databk/rustdesk-console/releases) · [Discord](https://discord.gg/vrQSJfqpwD)

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/Dashboard-Dark-zh.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/images/Dashboard-zh.png" />
  <img src="docs/images/Dashboard-zh.png" alt="RustDesk Console 仪表盘" width="100%" />
</picture>

</div>

---

> [!TIP]
> 需要完整的环境变量说明、Nginx HTTPS 反向代理配置、备份恢复步骤与常见问题排查？请直接查阅 **[完整运维手册（docs/guide.zh-CN.md）](docs/guide.zh-CN.md)**。

<a id="features"></a>

## ✨ 主要功能

<table>
<tr>
<td width="50%" valign="top">

### 🔐 认证与安全
首次启动可在网页完成管理员初始化；支持 OIDC 单点登录、LDAP / Active Directory 企业目录同步、多种两步验证（Passkey、TOTP 动态口令、邮箱验证码，支持自定义顺序与防锁死保护）、邮件找回密码及登录限流。

</td>
<td width="50%" valign="top">

### 🛡️ RBAC 权限与分组隔离
内置 37 项细粒度权限，区分全局管理与设备组操作范围。支持按用户组、设备组和自定义角色灵活授权，并可随时撤销会话或强制用户下线。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🌐 浏览器网页远控与 WebRTC P2P
直接在浏览器内远程控制桌面、传输文件或查看摄像头，支持按功能独立授权；中继模式兼容原版开源服务端，开启网页远控 P2P 模式（搭配 `databk/rustdesk-server` 与 RustDesk `1.5.0+` 被控端）支持 WebRTC 直连加速、自定义 STUN/TURN、实时画质监控与链路检测。

</td>
<td width="50%" valign="top">

### 🖥️ 集成 `hbbs` / `hbbr` 服务器管理
无需在各服务器节点安装额外服务，即可在控制台集中查看节点状态与实时日志、在线修改配置、断开活跃中继会话，并同步设备 ID 与 IP 黑名单。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📱 设备管理与克隆隔离
支持设备分组、筛选排序、批量管理与策略按优先级自动下发；内置 Windows 批量装机克隆冲突隔离，以及已删除设备保护与一键恢复。

</td>
<td width="50%" valign="top">

### 📦 自定义客户端构建
对接 [`databk/rustdesk-generator`](https://github.com/databk/rustdesk-generator) 通过 GitHub Actions 自动构建 Windows、Linux、macOS、Android 与 iOS 定制客户端，支持品牌定制、预置密码、界面与设置锁定、自定义安装包名称及代码签名。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📋 个人与共享地址簿
同时提供个人地址簿与团队共享地址簿，支持按用户或用户组授权，配备彩色标签、别名备注、批量导入、回收站与网页一键连接。

</td>
<td width="50%" valign="top">

### 📊 仪表盘、审计与运维
内置运行状态总览，完整记录连接、文件传输（支持导出 CSV）、安全告警与后台操作四类审计日志并按天自动清理；支持 SQLite、MySQL 8 与 MariaDB，提供多镜像源拉取与界面一键更新。

</td>
</tr>
</table>

<a id="screenshots"></a>

## 🖼️ 界面预览

<p align="center">
  <img src="docs/images/Devices-zh.png" alt="设备管理" width="49%" />
  <img src="docs/images/Address-Book-zh.png" alt="个人与共享地址簿" width="49%" />
  <br />
  <sub><strong>左：</strong>设备列表、在线状态、分组与策略管理 &nbsp;·&nbsp; <strong>右：</strong>个人与共享地址簿、彩色标签与一键网页远控入口</sub>
</p>

<p align="center">
  <img src="docs/images/File-Transfer-Logs-zh.png" alt="文件传输审计日志" width="49%" />
  <img src="docs/images/Roles-zh.png" alt="RBAC 角色权限管理" width="49%" />
  <br />
  <sub><strong>左：</strong>文件传输审计日志与 CSV 导出 &nbsp;·&nbsp; <strong>右：</strong>RBAC 角色列表与细粒度权限控制</sub>
</p>

<p align="center">
  <img src="docs/images/Server-Management-zh.png" alt="集成 hbbs / hbbr 服务器管理" width="49%" />
  <img src="docs/images/Custom-Clients-zh.png" alt="自定义客户端构建" width="49%" />
  <br />
  <sub><strong>左：</strong>集成 <code>hbbs</code> / <code>hbbr</code> 服务器管理 &nbsp;·&nbsp; <strong>右：</strong>GitHub Actions 自定义客户端构建记录与下载</sub>
</p>

<p align="center">
  <img src="docs/images/Web-Client-Settings-zh.png" alt="网页客户端网关检测" width="49%" />
  <img src="docs/images/Web-Client-Session-zh.png" alt="浏览器网页远控（WebRTC P2P）" width="49%" />
  <br />
  <sub><strong>左：</strong>网页客户端网关链路状态与实时连通性检测 &nbsp;·&nbsp; <strong>右：</strong>浏览器网页远控、顶部控制栏与 P2P 实时质量监测</sub>
</p>

<a id="architecture"></a>

## 🏗️ 系统架构

RustDesk Console 与标准 RustDesk 客户端协议完全兼容。可以先以基础模式对接已有的 `hbbs`/`hbbr` 服务器，也可以按需搭配本项目维护的 `databk/rustdesk-server`、`databk/rustdesk-generator` 与界面一键更新服务。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/architecture-zh-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/architecture-zh-light.svg" />
    <img src="docs/images/architecture-zh-light.svg" alt="RustDesk Console 系统架构" width="100%" />
  </picture>
</p>

<a id="quick-start"></a>

## 🚀 快速开始

### ⚡ 1. 一键安装（Linux / macOS，推荐）

支持 Linux / macOS（`amd64` / `arm64`），运行后通过中英文交互向导完成 **Docker Compose** 或 **Linux systemd** 部署，再次运行可直接管理更新、日志与卸载（[`install.sh`](install.sh)）：

**Linux**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh
```

**macOS（Docker Desktop）**

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

> [!TIP]
> **端口与访问**：部署完成后，请确保防火墙 / 安全组已放行 `21114` 端口（开启配套 `server` 时另需放行 `21115-21119` TCP 与 `21116` UDP），随后访问 `http://<服务器IP>:21114` 完成首次管理员初始化。公网长期使用建议前置 HTTPS 反向代理。

<details>
<summary>无交互命令行部署与常用参数（<code>install.sh --help</code>）</summary>

如需通过命令行参数无交互部署：

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh -o install.sh
# 示例：阿里云 ACR 镜像源 + 开启配套服务端与界面一键更新
sudo sh install.sh --yes --registry acr --profiles server,updater \
  --relay-address relay.example.com:21117
```

| 参数 | 说明 |
| :--- | :--- |
| `--lang <zh\|en>` | 指定界面语言（默认交互选择；非交互默认 `en`） |
| `--mode <auto\|docker\|systemd>` | 指定部署模式（非交互默认 `docker`） |
| `-y, --yes` / `--dry-run` | 无交互确认 / 仅预览执行计划，不修改宿主机 |
| `--dir <路径>` / `--port <端口或IP:端口>` | 安装目录与监听地址（默认 Linux `/opt/rustdesk-console`、macOS `~/rustdesk-console`、端口 `21114`） |
| `--registry <docker\|ghcr\|acr>` | 切换官方镜像源（国内推荐 `acr`） |
| `--profiles <none\|server\|updater\|server,updater>` | 开启可选服务；含 `server` 时需指定 `--relay-address <主机:端口>` |
| `--db-type <sqlite\|mysql\|mariadb>` | 指定数据库（MySQL/MariaDB 密码通过环境变量 `DB_PASSWORD` 传入） |
| `--install-docker` / `--no-start` | 缺少 Docker 时自动安装（Linux root）/ 仅生成文件暂不启动 |

</details>

---

### 🐳 2. 手动 Docker Compose 部署

如果你希望手动管理 [`docker-compose.yml`](docker-compose.yml) 与 `.env`，按以下三步启动即可：

1. 创建目录并下载配置文件（也可以手动将 [`docker-compose.yml`](docker-compose.yml) 与 [`.env.example`](.env.example) 下载到同一目录，并复制生成 `.env`）：

```bash
mkdir -p rustdesk-console && cd rustdesk-console
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/databk/rustdesk-console/main/.env.example
cp .env.example .env
```

2. 编辑 `.env`，取消注释并填入随机 `JWT_SECRET`：

```dotenv
# 随机生成，例如：openssl rand -hex 32
JWT_SECRET=请替换为足够长的随机字符串
```

3. 启动服务：

```bash
docker compose up -d
```

> [!NOTE]
> 默认会运行前端 `rustdesk-console-web` 与后端 `rustdesk-console` 两个容器。打开 `http://<服务器IP>:21114` 完成 `/setup` 管理员初始化即可使用（界面内置简体中文，可在右上角切换）。后续如需手动升级，执行 `docker compose pull && docker compose up -d` 即可。

---

### ⚙️ 3. 按需配置 `.env`（可选服务与镜像源）

除基础控制台外，你可以在 `.env` 中按需开启配套服务端（`server`）、界面一键更新（`updater`），或切换国内镜像源，保存后重新执行 `docker compose up -d` 即可生效。同时开启多个可选服务时，合并写在同一行 `COMPOSE_PROFILES` 中：

```dotenv
# 可选服务（按需三选一，留空则仅运行基础控制台）：
#   server         - 配套服务端 databk/rustdesk-server（hbbs + hbbr）
#   updater        - 界面一键更新服务
#   server,updater - 同时开启以上两项
COMPOSE_PROFILES=server,updater

# 仅当 COMPOSE_PROFILES 包含 `server` 时必填：
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=请替换为至少32位随机字符串

# 可选：统一切换后端、前端与 updater 的官方镜像源（默认 docker.io，均支持 amd64 / arm64）
#   ghcr.io                                                    - GitHub Container Registry
#   crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com - 阿里云 ACR（国内推荐）
CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
```

---

### 🖥️ 4. 可选服务：`server`（配套 `databk/rustdesk-server`）

在 `COMPOSE_PROFILES` 中启用 `server` 后，Compose 会一并部署本项目维护的 [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server)（`hbbs` + `hbbr`）。它与标准 RustDesk 客户端完全兼容，并补齐了原版开源服务端缺少的网页管理与网页远控 P2P 模式支持：

| 能力项 | 原版开源 `hbbs` / `hbbr` | 配套 `databk/rustdesk-server`（`server`） |
| :--- | :---: | :--- |
| 标准 RustDesk 客户端协议与网页远控中继 | ✅ | ✅ 完全兼容 |
| 网页远控 P2P 模式 | ❌ | ✅ 支持浏览器 P2P 直连（`hbbs` 补齐 WebRTC SDP 与双向 Trickle ICE 转发，需 RustDesk `1.5.0+` 被控端；原版服务端将自动回退中继模式） |
| 内置 `/v1` 管理 API 与网页界面 | ❌ | ✅ 查看节点状态、在线修改配置与实时日志 |
| 多中继节点（`hbbr`）集中管理 | ❌ | ✅ 自动向 `hbbs` 注册，无需在各节点单独安装额外服务 |
| 活跃中继会话与黑名单同步 | ❌ | ✅ 一键断开会话，设备 ID / IP 黑名单自动同步至全部中继 |
| 设备删除联动与在线状态排查 | ❌ | ✅ 删除同步释放/封禁 ID，自动补全设备 IP 并提示在线差异 |

服务启动后，登录控制台进入 **设置 → 服务器管理连接**，填写 `http://hbbs:21120` 与 `.env` 中相同的 `SERVER_MANAGEMENT_TOKEN` 即可接入管理。完整端口与配置说明见 [服务器管理文档](docs/server-management.zh-CN.md)。

---

### 🔄 5. 可选服务：`updater`（界面一键更新）

在 `COMPOSE_PROFILES` 中启用 `updater` 后，可直接在控制台网页界面检查新版本并发起升级——自动校验官方发布清单与 SHA-256 摘要，更新前自动备份数据并执行数据库迁移，失败时自动回滚。未启用时，界面仍会提示新版本，可继续通过 `docker compose pull && docker compose up -d` 手动更新。

如需调整备份保留数量、使用 MySQL / MariaDB，或直连 GitHub 受限，按需复制对应配置加入 `.env`：

```dotenv
# 保留最近几份更新备份（默认 3；设为 0 或 unlimited 则不自动清理）
SYSTEM_UPDATE_BACKUP_RETENTION=3

# 使用 MySQL / MariaDB 时必填，确认该数据库专用于本应用
SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true

# 直连 GitHub 受限时可配置代理（仅用于拉取约 2 KB 的更新清单，不影响 Docker 镜像拉取）
HTTPS_PROXY=http://192.168.1.2:7890
NO_PROXY=localhost,127.0.0.1

# 共享出口易触发 GitHub API 60 次/小时限流时，可填写只读 Token 提升至 5,000 次/小时
GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx
```

> [!WARNING]
> **权限说明**：`updater` 容器需要挂载 `/var/run/docker.sock` 以调用 Docker 重建容器（对外提供服务的 Console API 容器本身不挂载）；如环境不希望挂载 Docker socket，保持关闭并手动更新即可。详见 [系统更新与恢复](docs/system-update.zh-CN.md)。

<details>
<summary>故障恢复（<code>/setup</code> 重置）与旧版 <code>1.12.x</code> 迁移</summary>

- **无可用管理员时恢复 `/setup`**：先备份数据库，删除 `system_settings` 表中 `key = 'setup.completedAt'` 的记录后刷新 `/setup` 即可重新创建管理员（切勿用于重置已有管理员密码）。
- **从旧版 `1.12.x` 三容器模板迁移**：请按 [迁移步骤](docs/system-update.zh-CN.md#现有的-3-容器-compose-部署112x) 移除残留的 `docker-compose.override.yml`。

</details>

<a id="deployment-options"></a>

## 📦 其他部署方式

除上方推荐的 **一键安装** 与 **Docker Compose** 外，项目还提供以下部署方式，按宿主机环境选择即可：

| 部署方式 | 适用场景 | 界面一键更新 | 详细文档 |
| :--- | :--- | :---: | :--- |
| **一键安装（`install.sh`）** | Linux / macOS 快速配置与日常管理（Docker Compose 或 systemd） | ✅ | 见上方快速开始 · [运维手册](docs/guide.zh-CN.md) |
| **Docker Compose（手动）** | Linux 生产部署（支持 Docker Hub / GHCR / 阿里云 ACR） | ✅（`updater`） | 见上方快速开始 · [运维手册](docs/guide.zh-CN.md) |
| **系统安装包（Debian / 群晖 / 飞牛）** | Debian/Armbian `.deb`、群晖 DSM 7.2+ `.spk`、飞牛 fnOS `.fpk` | ❌ | [系统安装包说明](packaging/README.zh-CN.md) |
| **Linux systemd 安装器（离线包）** | 全新 Linux + systemd 主机，不依赖 Docker | ✅ | [标准 Linux 安装](docs/system-update.zh-CN.md#标准-linux-安装) |
| **独立可执行文件（SEA）** | Linux（glibc/musl）、Windows x64、macOS（x64/arm64），免装 Node.js | ❌ | [Releases](https://github.com/databk/rustdesk-console/releases) · [数据库迁移](docs/database-migrations.zh-CN.md) |
| **OpenWrt 原生安装包与 LuCI** | OpenWrt 25.12+ 软路由（`x86_64` / `aarch64_generic`，Nightly 自动构建） | ❌ | [OpenWrt 指南](openwrt/README.zh-CN.md) |
| **Docker CLI / 源码构建** | 自定义编排、快速验证或二次开发（`Node.js >= 20`） | ❌ | [运维手册](docs/guide.zh-CN.md#方式四docker-cli) · [贡献指南](CONTRIBUTING.md) |

### 📦 系统安装包（Debian / 群晖 DSM 7 / 飞牛 fnOS）

项目提供开箱即用的独立系统安装包（包含 Console 后端与官方前端，**不含** `hbbs`/`hbbr`，统一监听 `21114` 端口），在 [Releases](https://github.com/databk/rustdesk-console/releases) 的 `packages-*` 标签下发布并附带 `SHA256SUMS` 校验文件：

| 目标系统 | 架构 | 安装包文件名 | 备注 |
| :--- | :--- | :--- | :--- |
| **Debian / iNextOS / Armbian** | `amd64`, `arm64` | `rustdesk-console_<ver>_<arch>.deb` | glibc 2.36+，内置 systemd 服务与自动迁移 |
| **群晖 Synology DSM 7.2+** | `x86_64`, `armv8` | `rustdesk-console-<arch>-<ver>-0001.spk` | 需先在套件中心安装并启用 `Node.js_v26` |
| **飞牛 fnOS 原生版** | `x86`, `arm` | `rustdesk-console-fnos-native-<arch>-<ver>.fpk` | 独立运行，无 Node.js 依赖（手动上传安装） |
| **飞牛 fnOS Docker 版** | `all`（x86_64 / arm64） | `rustdesk-console-fnos-docker-<ver>.fpk` | 启动时自动拉取官方镜像（手动上传安装） |

以 Debian / Armbian 为例，下载后直接安装：

```bash
sudo apt install ./rustdesk-console_<ver>_amd64.deb
sudo systemctl status rustdesk-console
```

安装后访问 `http://<主机>:21114/setup` 创建管理员账号。群晖套件中心、飞牛 fnOS 安装细节与手动构建说明见 [系统安装包说明](packaging/README.zh-CN.md)。

### 🐧 Linux systemd 安装器

适用于全新 Linux + systemd 主机。可直接运行上方一键脚本选择 systemd 模式（`sudo sh install.sh --mode systemd`），或从 [Releases](https://github.com/databk/rustdesk-console/releases) 下载对应平台包解压后手动执行：

```bash
# 标准安装（要求全新主机布局）
sudo ./deployment/install-linux.sh

# 如需指定版本或初始配置：
# sudo ./deployment/install-linux.sh --backend-tag <后端版本> --web-tag <前端版本> --config <配置文件>
```

安装完成后打开 `http://<主机>:21114/setup` 创建管理员账号（详见 [标准 Linux 安装](docs/system-update.zh-CN.md#标准-linux-安装)）。

### 💻 独立可执行文件（Linux / Windows / macOS）

每次发布均在 [Releases](https://github.com/databk/rustdesk-console/releases) 提供免装 Node.js 的压缩包（支持 Linux glibc/musl x64/arm64、Windows x64、macOS x64/arm64）。下载解压后配置 `.env` 即可运行（升级前执行一次迁移）：

```bash
./rustdesk-console migrate
./rustdesk-console
```

### 📡 OpenWrt 原生安装包与 LuCI（25.12+）

提供基于 OpenWrt 25.12+ APK 体系的原生包（`rustdesk-console` 与多语言 `luci-app-rustdesk-console`），已在 `x86_64` 实体虚拟机与 `aarch64_generic` QEMU 验证（Nightly 工作流自动构建 APK，完整构建与配置见 [OpenWrt 指南](openwrt/README.zh-CN.md)）：

```sh
# 1. 安装对应架构的 APK 包
apk update
apk --allow-untrusted add ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk

# 2. 绑定路由器局域网 IP 并启动（替换为你的局域网地址）
uci set rustdesk-console.main.bind_addr='192.168.1.1'
uci set rustdesk-console.main.enabled='1'
uci commit rustdesk-console
/etc/init.d/rustdesk-console start
```

### 🐳 Docker CLI（不使用 Compose）

适合快速验证或自定义容器编排（支持 Docker Hub、GHCR 与阿里云 ACR 镜像，均含 `amd64` / `arm64`；后续需手动拉取新镜像重建）：

```bash
docker network create rustdesk-net

docker run -d \
  --name rustdesk-console \
  --network rustdesk-net \
  -e JWT_SECRET=请替换为足够长的随机字符串 \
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

### 🛠️ 从源码构建

需要 `Node.js >= 20.0.0` 与 `npm >= 9.0.0`（开发与提交规范见 [贡献指南](CONTRIBUTING.md)）：

```bash
git clone https://github.com/databk/rustdesk-console.git
cd rustdesk-console
npm install && cp .env.example .env
# 编辑 .env，设置随机 JWT_SECRET（如 openssl rand -hex 32）
npm run build && node dist/main.js migrate && npm run start:prod
```

<a id="related-projects"></a>

## 🧩 相关项目

| 仓库 / 镜像 | 定位 | 说明 |
| :--- | :--- | :--- |
| [`databk/rustdesk-console`](https://github.com/databk/rustdesk-console) | 后端 *（本仓库）* | NestJS API、认证与 RBAC、网页远控网关、一键更新服务与数据库迁移 |
| [`databk/rustdesk-console-web`](https://github.com/databk/rustdesk-console-web) | Web 前端 | 多语言管理界面，内置浏览器网页远控与浅色/暗黑主题 |
| [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) | 配套服务端 | 兼容官方协议的 `hbbs`/`hbbr`，内置 `/v1` 管理 API 与 WebRTC 信令转发 |
| [`databk/rustdesk-generator`](https://github.com/databk/rustdesk-generator) | 客户端构建 | 配合 GitHub Actions 构建 5 大平台定制 RustDesk 客户端 |

<a id="documentation"></a>

## 📚 文档导航

全部文档均已提供完整的简体中文与英文版本（可在任意文档顶部切换语言）：

| 文档 | 内容 |
| :--- | :--- |
| **[完整运维手册](docs/guide.zh-CN.md)** | 完整部署步骤、环境变量说明、Nginx HTTPS 反代、备份恢复、界面对照与 FAQ |
| [独立系统安装包（Debian / 群晖 / 飞牛）](packaging/README.zh-CN.md) | `.deb`、`.spk`、`.fpk` 独立安装包安装、版本规则与构建说明 |
| [网页远控权限、P2P 与审计说明](docs/web-client-integration.zh-CN.md) | 网页远控权限、WebRTC P2P 安全边界与审计说明 |
| [网页远控网关部署](deploy/web-client-gateway/README.zh-CN.md) | 反向代理 WebSocket 配置与浏览器访问加固 |
| [服务器管理（`hbbs` / `hbbr`）](docs/server-management.zh-CN.md) | 服务端架构、权限、配置生命周期与旧布局迁移 |
| [系统更新与恢复](docs/system-update.zh-CN.md) | Docker / Linux systemd 一键更新、预检规则、备份与恢复 |
| [数据库迁移与多副本部署](docs/database-migrations.zh-CN.md) | SQLite / MySQL 8 / MariaDB 10.6+ 迁移规范与多副本部署 |
| [Windows 克隆机隔离](docs/clone-isolation.zh-CN.md) | 批量装机重复 UUID 隔离机制与回滚说明 |
| [已删除设备与恢复](docs/device-tombstones.zh-CN.md) | 已删除设备记录、`ID_DELETED` 响应与一键恢复 |
| [日志配置与排障指南](docs/logging.zh-CN.md) | `LOG_LEVEL`、慢查询日志与常用排障命令 |
| [用户组接口说明](docs/user-groups-api.zh-CN.md) | 用户组 CRUD、成员批量迁移与地址簿授权规则 |
| [OpenWrt 原生安装包与 LuCI](openwrt/README.zh-CN.md) | 原生 APK 与 LuCI 构建、安装、UCI 配置与验证指南 |
| [贡献指南](CONTRIBUTING.md) | 开发环境配置、代码规范与 Conventional Commits |

## 🛠️ 技术栈与许可

`NestJS 11` · `TypeScript` · `TypeORM 0.3` · `SQLite` · `MySQL 8` · `MariaDB 10.6+` · `JWT & Passport` · `WebAuthn / Passkey` · `TOTP` · `OIDC` · `LDAP (ldapts)` · `WebSocket (ws)` · `Node SEA`

- **安全反馈**：发现安全漏洞请通过 [GitHub Security Advisories](https://github.com/databk/rustdesk-console/security/advisories/new) 私下提交，切勿在公开 Issue 中披露。
- **开源协议**：本项目基于 [AGPL-3.0](LICENSE) 开源许可发布。

## 📈 Star 趋势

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

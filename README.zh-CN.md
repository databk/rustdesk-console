<h1 align="center">
  <br>
  <a href="https://github.com/databk/rustdesk-console"><img src="https://raw.githubusercontent.com/rustdesk/rustdesk/master/res/logo.svg" alt="RustDesk Console" width="128" /></a>
  <br>
  RustDesk Console 中文手册
  <br>
</h1>
<div align="center">

**面向 RustDesk 生态的企业级管理平台**

[![License](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Docker Pulls](https://img.shields.io/docker/pulls/databk/rustdesk-console.svg?logo=docker&logoColor=white)](https://hub.docker.com/r/databk/rustdesk-console)

[English](README.md) · [简体中文](README.zh-CN.md) · [Discord](https://discord.gg/vrQSJfqpwD) · [前端项目](https://github.com/databk/rustdesk-console-web)

</div>

---

> 本手册根据仓库中的英文文档整理，目的是让中文用户能够独立完成部署、初始化和日常运维。
> 如中文手册与英文文档存在差异，请以英文文档和实际代码为准，并欢迎提交 Issue 或 PR 指正。

## 📖 目录

- [这是什么](#这是什么)
- [功能概览](#功能概览)
- [部署方式怎么选](#部署方式怎么选)
- [一键安装（Linux / macOS）](#一键安装linux--macos)
- [方式一：Docker Compose（推荐）](#方式一docker-compose推荐)
- [方式二：Docker CLI](#方式二docker-cli)
- [方式三：预编译二进制](#方式三预编译二进制)
- [方式四：从源码构建](#方式四从源码构建)
- [配置项说明](#配置项说明)
- [首次登录与初始化](#首次登录与初始化)
- [界面菜单对照](#界面菜单对照)
- [日常使用](#日常使用)
- [集成 hbbs / hbbr 服务器管理](#集成-hbbs--hbbr-服务器管理)
- [网页远控（Web 客户端）](#网页远控web-客户端)
- [系统更新](#系统更新)
- [数据备份与恢复](#数据备份与恢复)
- [反向代理与 HTTPS](#反向代理与-https)
- [常见问题](#常见问题)
- [目录与文件](#目录与文件)
- [相关文档](#相关文档)
- [贡献与许可](#贡献与许可)

## 这是什么

RustDesk Console 是一个可自建的 RustDesk 管理控制台，用于替代 RustDesk Server Pro 的集中管理能力。前端内置简体中文界面，可在右上角的语言菜单中切换。它由两部分组成：

- **后端**（本仓库）：NestJS + TypeORM，提供 API、鉴权、设备与用户管理、审计、更新等能力。
- **前端**（[rustdesk-console-web](https://github.com/databk/rustdesk-console-web)）：浏览器管理界面，默认通过 `21114` 端口访问。

Console 不替代 hbbs/hbbr。它管理的是"谁可以使用、能管理哪些设备、操作留下什么记录"；实际的远程连接仍由 RustDesk 的 ID 服务器（hbbs）和中继服务器（hbbr）完成，客户端协议保持兼容。

## 功能概览

| 模块 | 能力 |
| --- | --- |
| 🔐 认证与安全 | JWT、TOTP 两步验证、OIDC 单点登录、Passkey、邮箱验证、登录限流 |
| 📱 设备管理 | 设备分组、在线状态、策略下发、批量操作、强制断开 |
| 📋 地址簿 | 个人地址簿与共享地址簿、标签整理、设备条目管理、访问规则 |
| 🎯 策略配置 | 按设备 / 用户 / 用户组分配策略，按优先级解析，心跳下发 |
| 📊 仪表盘 | 总览统计、趋势分析、实时监控、多指标展示 |
| 🔍 审计与合规 | 连接、文件传输、安全告警、控制台操作日志 |
| 🖥️ 服务器管理 | 在 Console 内管理 hbbs/hbbr 节点、中继与密钥 |
| 🌐 Web 客户端 | 在浏览器中发起受控的远程桌面与文件传输 |

> 界面截图见[下方](#界面截图)。

### 界面截图

| 仪表盘 | 设备管理 |
| --- | --- |
| <img src="docs/images/Dashboard.png" alt="仪表盘" /> | <img src="docs/images/Devices.png" alt="设备管理" /> |
| **个人地址簿** | **文件传输审计** |
| <img src="docs/images/Personal Adress Book.png" alt="个人地址簿" /> | <img src="docs/images/File Transfer Logs.png" alt="文件传输审计" /> |

## 部署方式怎么选

| 方式 | 适合场景 | 是否支持界面内自动更新 |
| --- | --- | --- |
| Docker Compose | 生产环境首选，Linux Docker 主机 | ✅ 支持（按需启用 `updater` profile） |
| 预编译二进制 + `install-linux.sh` | 全新 Linux + systemd 主机，不想依赖 Docker | ✅ 支持 |
| Docker CLI 手动运行 | 临时测试、已有自定义编排 | ❌ 手动更新 |
| 源码运行 | 开发、二次开发 | ❌ 手动更新 |
| Windows / macOS 二进制 | 本地试用 | ❌ 手动更新 |

> "自动更新"指管理员在 **系统更新**（System update）中触发受控更新。它只接受官方稳定版、且后端与前端版本互相兼容；启动时不会自动升级。

## 一键安装（Linux / macOS）

支持 `x86_64`（`amd64`）与 `arm64`（`aarch64`）主机，运行后自动进入支持 **English / 简体中文实时切换**、方向键原位切换与原位编辑、右侧选项说明与实时预览底栏的全屏终端配置面板（在已部署主机重跑时自动进入已有实例管理页：Docker Compose 支持一键更新（不改动已有 `.env`）、状态日志、重启、续装或清理未完成残留、以及两级安全卸载（默认保留 `.env` 与数据，彻底删除需输入 `DELETE` 确认）；Linux systemd 支持查看状态与日志、重启服务及更新/恢复指引；也支持通过 `--yes` 开启命令行无交互模式，可搭配 `--lang` 指定语言），同时覆盖 **Docker Compose**（可选 Docker Hub / GHCR / 阿里云 ACR 镜像源、配套 `server` 服务端与 `updater` 界面一键更新）和 **Linux systemd 原生安装**（自动识别 `glibc` / `musl`，校验 `update-manifest.json` 与压缩包 SHA-256 后调用官方 `deployment/install-linux.sh`）。

> **首次启动前**：请限制对 `21114` 端口的访问（例如仅允许本机或可信局域网），直到完成 `/setup` 初始化。仅 Docker 模式支持在配置向导中将访问端口设为 `127.0.0.1:21114` 或通过 `--port 127.0.0.1:21114` 仅监听本机；Linux systemd 模式无 `--port` 选项且启动后立即监听 `0.0.0.0:21114`，请在运行安装命令前先通过宿主机防火墙或安全组限制 `21114` 端口访问。

```bash
# Linux（默认安装到 /opt/rustdesk-console）
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sudo sh

# macOS + Docker Desktop（无需 sudo，默认安装到 ~/rustdesk-console）
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh | sh
```

如需先下载检查再运行，或通过命令行参数无交互部署（完整参数见 `sh install.sh --help`）：

```bash
curl -fsSL https://raw.githubusercontent.com/databk/rustdesk-console/main/install.sh -o install.sh
# 示例：使用阿里云 ACR 镜像源并开启配套服务端与界面一键更新
sudo sh install.sh --yes --registry acr --profiles server,updater --relay-address relay.example.com:21117
```

## 方式一：Docker Compose（推荐）

### 1. 准备文件

在 Linux Docker 主机上新建一个目录（例如 `/opt/rustdesk-console`），下载以下两个文件到该目录：

- [`docker-compose.yml`](docker-compose.yml)
- [`.env.example`](.env.example)

### 2. 配置 `.env`

```bash
cd /opt/rustdesk-console
cp .env.example .env
chmod 600 .env
```

编辑 `.env`，取消注释并填写必需的密钥：

```dotenv
# 随机生成，例如：openssl rand -hex 32
JWT_SECRET=请替换为足够长的随机字符串
```

> **首次启动前**：请限制对 `21114` 端口的访问（例如仅允许本机或可信局域网），直到完成 `/setup` 初始化，避免他人抢先创建超级管理员。

### 3. 启动

```bash
docker compose up -d
```

默认启动 2 个容器（`rustdesk-console` 后端与 `rustdesk-console-web` 前端），启动后浏览器访问：

```text
http://服务器IP:21114
```

首次访问会进入初始化页面，填写用户名、密码等信息即可创建超级管理员。

默认模式下通过 `docker compose pull && docker compose up -d` 手动更新（控制台右上角仍会提示新版本，但不会自动升级）。如需开启界面一键更新、配套部署服务端或切换镜像源，请按需展开下方说明；修改 `.env` 后重新执行 `docker compose up -d` 即可生效。

<details>
<summary>按需启用：界面一键更新（<code>updater</code>）</summary>

希望在管理界面中直接触发受控更新（校验官方稳定版清单、自动备份数据、执行迁移、失败自动回滚）时，在 `.env` 中加入：

```dotenv
COMPOSE_PROFILES=updater
```

重新执行 `docker compose up -d` 会额外启动独立的 `updater` 容器。

> **关于 `/var/run/docker.sock`**：启用 `updater` 后，`updater` 及其执行更新时的临时任务容器需要挂载宿主机 `/var/run/docker.sock`，以便调用 Docker 引擎拉取镜像并重建容器（对外提供服务的业务 API 容器始终不挂载该 socket）。
> `/var/run/docker.sock` 是 Docker 守护进程的控制接口，挂载它意味着该容器拥有管理宿主机容器的权限（即使未开启 `privileged`）。请保护好部署目录、`.env` 和管理员凭据；若安全规范不允许容器访问 Docker socket，请保持默认不启用 `updater`，改为手动更新。

常用可选参数：

- `SYSTEM_UPDATE_BACKUP_RETENTION=3`：保留最近几份已完成更新的备份（默认 `3`，设为 `0` 或 `unlimited` 关闭自动清理）。
- `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`：使用 MySQL / MariaDB 时需显式开启，确认该库专用于本应用。

完整规则与恢复方式见[系统更新](#系统更新)及 [Managed system updates](docs/system-update.md)。

</details>

<details>
<summary>按需启用：配套 RustDesk 服务端（<code>server</code> — <code>databk/rustdesk-server</code>）</summary>

`server` profile 启动的是本项目配套维护的 [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) 镜像（包含 `hbbs` 和 `hbbr`），与标准 RustDesk 客户端协议完全兼容。

**相比原版开源 `hbbs`/`hbbr` 的优势**：

- **内置管理 API，可在控制台集中管控**：原版开源服务端不提供管理控制接口；`databk/rustdesk-server` 内置 `/v1` 管理 API，可在 Console 网页中直接查看节点与中继状态、查看并断开活跃中继会话、实时查看日志、修改并应用服务配置，以及统一管理并同步设备 ID / IP 封禁黑名单。
- **零侵入式多中继接入**：`hbbr` 通过出站 WebSocket 自动向 `hbbs` 注册并由 `hbbs` 代理管理，无需在每台节点安装 agent，也无需挂载 `docker.sock`。
- **设备生命周期与异常诊断联动**：在 Console 删除设备时可同步通知 `hbbs` 释放设备 ID，并结合 `hbbs` 注册状态补全设备 IP 及排查在线状态异常。
- **开箱衔接网页远控且更新隔离**：同一 Compose 内网可直接配合 Console 网页远控使用；`hbbs`（`./data/server`）与 `hbbr`（`./data/server-relay`）数据独立，Console 更新不会启停或改动服务端。

在 `.env` 中加入以下配置（如需同时开启界面一键更新，改为 `COMPOSE_PROFILES=server,updater`）：

```dotenv
COMPOSE_PROFILES=server
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=请替换为至少32位随机字符串
```

执行 `docker compose up -d` 后，登录 Console 进入 **设置 → 服务器管理连接**，填写管理地址 `http://hbbs:21120` 与相同的 `SERVER_MANAGEMENT_TOKEN` 即可。端口说明与详细用法见[集成 hbbs / hbbr 服务器管理](#集成-hbbs--hbbr-服务器管理)。

</details>

<details>
<summary>按需配置：切换官方镜像源（阿里云 ACR / GHCR）与代理</summary>

**切换官方镜像源**：在 `.env` 中设置 `CONSOLE_IMAGE_REGISTRY`（填写仓库主机名，不带末尾斜杠，默认 `docker.io`），即可统一切换 `rustdesk-console`、`rustdesk-console-web` 和 `updater` 的镜像源（均支持 `linux/amd64` 与 `linux/arm64`）：

```dotenv
# Docker Hub（默认）：docker.io
# GitHub Container Registry：ghcr.io
# 阿里云 ACR（国内推荐）：crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
CONSOLE_IMAGE_REGISTRY=crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com
```

**直连 GitHub 受限时（仅启用 `updater` 需要）**：

```dotenv
# 仅用于 updater 拉取 GitHub 更新清单（约 2 KB），镜像本体仍由宿主机 Docker 从上方镜像源直接拉取
HTTPS_PROXY=http://192.168.1.2:7890
NO_PROXY=localhost,127.0.0.1
# 共享出口易触发 GitHub API 60 次/小时限流时，可填写只读 Token 提升至 5,000 次/小时
# GITHUB_TOKEN=
```

修改 `.env` 后执行 `docker compose up -d` 生效。

</details>

<details>
<summary>从旧版 1.12.x Compose 模板迁移</summary>

如果此前使用的是带 `docker-compose.override.yml` 的旧版三容器模板，切换至新版 `docker-compose.yml` 时请按[迁移步骤](docs/system-update.md#existing-3-container-compose-installations-112x)移除残留的 `docker-compose.override.yml`，否则 Compose 会继续加载旧的镜像摘要锁定文件，导致手动更新不生效或预检报 `DEPLOYMENT_IMAGE_PINNED`。

</details>

### 4. 生产环境注意事项

- 不要直接把未加密的 `21114` 暴露到公网，请在前面放置 HTTPS 反向代理。
- 保护好 `.env`、`data/` 和恢复快照。
- 后端业务进程以 UID/GID `1000` 运行，`data/` 需要对该账号可写。

## 方式二：Docker CLI

适合快速验证。这种方式没有受控更新器，后续需要手动更新镜像。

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

镜像同时发布在 Docker Hub（`databk/rustdesk-console`）、GitHub Container Registry（`ghcr.io/databk/rustdesk-console`）和阿里云 ACR（`crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com/databk/rustdesk-console`），支持 `linux/amd64` 与 `linux/arm64`。国内拉取困难时可使用阿里云 ACR 镜像。

## 方式三：预编译二进制

每次发布都会提供 SEA（Single Executable Application）压缩包：

- Linux：x64 / arm64（注意选择匹配的 libc）
- Windows：x64
- macOS：x64 / arm64

从 [Releases](https://github.com/databk/rustdesk-console/releases) 下载对应包，并核对发布页的 SHA-256。解压后请保留完整目录（包含原生模块和模板），不需要另外安装 Node.js。

**全新 Linux + systemd 主机**可以执行：

```bash
sudo ./deployment/install-linux.sh
```

安装器会一并安装后端、前端、依赖工具和更新服务。安装完成后，打开 `http://<主机>:21114/setup` 创建超级管理员。

可选参数：

```bash
sudo ./deployment/install-linux.sh \
  --backend-tag <后端版本> \
  --web-tag <前端版本> \
  --config <初始配置文件>
```

安装器要求全新的主机布局，已存在的数据、配置、服务文件或 release 链接会被拒绝。详细说明见 [标准 Linux 安装](docs/system-update.md#standard-linux-installation)。

**直接运行可执行文件、源码部署、Windows/macOS** 使用手动更新流程。手动启动前先执行迁移：

```bash
./rustdesk-console migrate
```

升级前务必备份数据库。

## 方式四：从源码构建

要求：Node.js ≥ 20.0.0，npm ≥ 9.0.0。

```bash
git clone https://github.com/databk/rustdesk-console.git
cd rustdesk-console
npm install
cp .env.example .env
# 编辑 .env
npm run build
node dist/main.js migrate
npm run start:prod
```

开发模式与常用命令：

| 命令 | 作用 |
| --- | --- |
| `npm run start:dev` | 监听文件变化启动 |
| `npm run lint` | 运行 ESLint（自动修复） |
| `npm run format` | 运行 Prettier |
| `npm test` | 单元测试 |
| `npm run test:cov` | 带覆盖率的测试 |
| `npm run test:e2e` | 端到端测试 |
| `npm run build` | 生产构建 |
| `npm run db:migrate` | 构建并执行数据库迁移 |
| `npm run db:show` | 查看未执行的迁移 |

## 配置项说明

以下是最常用的环境变量。完整示例见 [`.env.example`](.env.example)。

### 基础配置

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 后端监听端口 |
| `JWT_SECRET` | 无（生产必须设置） | JWT 签名密钥，泄漏后需立即更换并使所有会话失效 |
| `LOG_LEVEL` | `log` | 最低输出日志级别：`verbose`、`debug`、`log`（别名 `info`）、`warn`（别名 `warning`）、`error`、`fatal`；排查问题时可设为 `debug`。详见 [日志文档](docs/logging.md) |
| `DB_LOG` | `errors` | 数据库日志模式：`off`（关闭）、`errors`（记录失败和慢查询）、`queries`（额外记录所有 SQL 语句，需同时设 `LOG_LEVEL=debug`） |
| `DB_SLOW_QUERY_MS` | `1000` | 慢查询阈值（毫秒），超过此值的查询记录为警告；设为 `0` 可禁用 |
| `TRUSTED_PROXY` | `false`（Compose 部署为 `true`） | 是否信任反向代理转发的客户端地址。开启后控制台审计记录取 `X-Forwarded-For` 最右侧的地址（即紧邻控制台的代理看到的地址）；仅当所有请求都经由该代理到达控制台时开启，否则客户端可伪造地址 |
| `DATA_DIR` | `./data` | 数据目录，存放 SQLite 数据库、头像、Nexus 构建产物等 |
| `DEVICE_CLONE_ISOLATION` | `false` | 是否按 `(UUID, RustDesk ID)` 区分克隆客户端，见 [clone-isolation.md](docs/clone-isolation.md) |

> 首次访问 Web 界面会跳转到 `/setup`，由访问者创建超级管理员。

### 数据库

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `DB_TYPE` | `sqlite` | `sqlite`、`mysql` 或 `mariadb` |
| `DB_HOST` | `localhost` | MySQL 主机 |
| `DB_PORT` | `3306` | MySQL 端口 |
| `DB_USERNAME` | `root` | MySQL 用户名（Compose 默认 `rustdesk_console`） |
| `DB_PASSWORD` | 空 | MySQL 密码 |
| `DB_DATABASE` | `rustdesk_console` | 数据库名 |
| `DB_MIGRATE_ON_START` | `1` | Docker 启动时是否先执行数据库迁移 |

使用 MySQL 时：

- 需要 MySQL 8.0.13 或更高版本；MariaDB 10.6 或更高版本用 `DB_TYPE=mariadb` 选择（MariaDB 需要独立的 TypeORM 方言，不能用 `DB_TYPE=mysql`）。
- 自动更新要求该 schema 专用于本应用，并显式设置 `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true`。
- 多副本部署时，先单独执行一次迁移，再给所有副本设置 `DB_MIGRATE_ON_START=0`。标准 Compose 已将该变量透传给后端。

### Compose、镜像源与更新器

| 变量 | 说明 |
| --- | --- |
| `COMPOSE_PROFILES` | 控制随 Console（后端 + 前端）一并启动哪些可选服务：<br>• 留空（默认）：仅启动 Console，使用手动更新，可配合已有 `hbbs`/`hbbr`<br>• `updater`：额外启动独立界面一键更新容器（会挂载 `/var/run/docker.sock`）<br>• `server`：额外启动本项目配套的 `databk/rustdesk-server`（含内置管理 API 的 `hbbs` + `hbbr`，兼容标准 RustDesk 客户端）<br>• `server,updater`：同时启用配套服务端与界面一键更新 |
| `CONSOLE_IMAGE_REGISTRY` | Console 三个服务（后端/前端/`updater`）的官方镜像仓库主机名（不带末尾斜杠），默认 `docker.io`（Docker Hub）；可设为 `ghcr.io`（GitHub Container Registry）或阿里云 ACR `crpi-8wc5qc1w5xy96oh3.cn-hangzhou.personal.cr.aliyuncs.com`（国内推荐） |
| `RUSTDESK_RELAY_ADDRESS` | 对外公布给 RustDesk 客户端的中继地址（`host:port`），例如 `relay.example.com:21117`（仅启用 `server` profile 时必填） |
| `SERVER_MANAGEMENT_TOKEN` | Console 与本项目 `databk/rustdesk-server`（`hbbs`/`hbbr`）之间的共享管理令牌，至少 32 位随机字符（仅启用 `server` profile 时必填） |
| `HTTPS_PROXY` / `NO_PROXY` | 透传给 `updater` 及其临时更新 worker，用于在直连 GitHub 受限时拉取官方更新清单；`HTTP_PROXY`/`ALL_PROXY` 会被自动剥离，不影响内网健康检查，也不影响 Docker 走 ACR 拉取镜像本体 |
| `GITHUB_TOKEN` | 仅透传给 `updater` 并只发往 `api.github.com`（业务 API 容器启动时清除），用于把 GitHub Releases API 限额从 60 次/小时提高到 5,000 次/小时 |
| `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA` | 确认 MySQL/MariaDB schema 专用于本应用（MySQL 自动更新必填 `true`） |
| `SYSTEM_UPDATE_BACKUP_RETENTION` | `updater` 自动更新保留的已完成更新备份数量，默认 `3`（设为 `0` 或 `unlimited` 关闭自动清理；活动任务和恢复材料永不自动清理） |
| `SYSTEM_UPDATE_BACKEND_CONTAINER` / `SYSTEM_UPDATE_WEB_CONTAINER` | 仅非 Compose 自定义 Docker 拓扑时用于显式指定配对的后端/前端容器名 |
| `SYSTEM_UPDATE_INSTALLATION` | Linux systemd 更新器安装记录路径，由标准安装器生成 |
| `SYSTEM_UPDATE_SOCKET` | 更新器 Unix socket 路径，由标准部署自动生成 |
| `SYSTEM_UPDATE_MAINTENANCE_FILE` | 维护栅栏文件路径，由标准部署自动生成 |
| `SYSTEM_UPDATE_SOCKET_GID` | 可访问更新器 socket 的组 ID，默认 `1000` |
| `SOURCE_COMMIT` | 由官方构建注入，生产环境不要覆盖 |

## 首次登录与初始化

1. 浏览器打开 `http://服务器IP:21114`；如果数据库尚未初始化，会自动跳转到 `/setup`。
2. 在初始化页面填写用户名、显示名称（可选）、邮箱（可选）和密码，创建首个超级管理员。
3. 创建成功后会自动登录。
4. 如果数据库已经初始化过，`/api/setup` 会返回冲突，已有账号密码保持不变。
5. 登录后建议：
   - 按需配置 SMTP（用于邮箱验证和找回密码）；
   - 按需配置 OIDC / LDAP；
   - 创建角色和用户组，不要长期共用超级管理员账号。

> 如果 `/setup` 提示控制台已完成初始化，但没有任何管理员可以登录（例如手工删除了管理员记录），请先备份数据库，并重新限制对 `21114` 端口的访问直到初始化完成，再删除 `system_settings` 表中 `key = 'setup.completedAt'` 的记录，然后重新打开 `/setup` 创建管理员。不要仅删除该记录来重置已有管理员密码。

> 如果忘记了超级管理员密码：控制台中保存的是 bcrypt 哈希，无法"查看"原密码。请优先通过已配置的 SMTP 使用"忘记密码"流程；没有邮件服务时，需要由部署管理员恢复数据库备份或按运维流程处理。

## 界面菜单对照

右上角语言菜单可以切换 **简体中文** 和 **English**。下表同时列出中文界面与英文界面的名称，方便对照英文文档和社区教程：

| 中文界面 | 英文界面 | 说明 |
| --- | --- | --- |
| 仪表盘 | Dashboard | 设备、连接、告警等总览 |
| 设备管理 | Devices | 设备列表、分组、策略、批量操作 |
| 地址簿 → 个人地址簿 | Address Books → Personal | 当前用户的个人地址簿 |
| 地址簿 → 共享地址簿 | Address Books → Shared | 按规则共享给用户/组的地址簿 |
| 用户管理 | Users | 用户管理、启禁用、所属用户组 |
| 审计日志 → 连接审计 | Audit Logs → Connection | 远程连接记录 |
| 审计日志 → 文件审计 | Audit Logs → File Transfer | 文件传输记录 |
| 审计日志 → 告警审计 | Audit Logs → Alarm | 安全告警 |
| 审计日志 → 控制台审计 | Audit Logs → Console | 管理操作记录 |
| 角色管理 | Roles | 权限与设备组范围 |
| 策略管理 | Strategies | 设备/用户/组策略配置 |
| 组管理 → 用户组 | Groups → User Groups | 用户分组 |
| 组管理 → 设备组 | Groups → Device Groups | 设备分组 |
| 设置 → 常规设置 | Settings → General Settings | 站点与通用配置 |
| 设置 → SMTP 配置 | Settings → SMTP Configuration | 邮件服务 |
| 设置 → OIDC 提供商 | Settings → OIDC Providers | 单点登录提供商 |
| 设置 → LDAP 配置 | Settings → LDAP Configuration | LDAP 目录 |
| 设置 → 网页客户端 | Settings → Web Client | 浏览器远控网关 |
| 设置 → 服务器管理连接 | Settings → Server Management | hbbs/hbbr 连接配置 |
| 自定义客户端 | Custom Clients | 定制客户端构建 |
| 个人中心 | Account | 个人资料、密码、两步验证 |

## 日常使用

### 设备

- 客户端需要在 RustDesk 中把 ID 服务器指向你的 hbbs，设备才会注册到 Console。
- 设备可以分配到**设备组**，角色再按设备组授权，实现"只能看/只能连自己组的设备"。
- 支持批量操作和强制断开。强制断开依赖客户端在线且心跳正常。

### 用户、用户组与角色

- 每个用户只能属于一个**用户组**；删除用户组时，成员会移动到默认组，相关地址簿授权会一并清理。
- 用户组与设备组是两套概念，不要混淆。
- **角色**决定权限和设备范围。除系统所有者外，普通用户必须显式获得权限。
- 网页远控还需要单独的 `web_client.connect`（文件传输另需 `web_client.file_transfer`），详见[网页远控](#网页远控web-客户端)。

### 地址簿

- 个人地址簿只对本人可见。
- 共享地址簿可以授权给用户或用户组。
- 地址簿条目引用设备，但仍受角色和设备范围约束，不能借此绕过设备权限。

### 策略

- 策略可以分配给设备、用户或用户组。
- 多个来源冲突时按优先级解析，最终通过心跳下发给客户端。
- 修改策略后，等待客户端下一次心跳生效；离线设备不会立即应用。

### 审计

- 连接、文件传输、安全告警、控制台操作分别记录。
- 审计日志用于追踪"谁在什么时候对哪台设备做了什么"。
- 排查问题时，优先查看 Console 审计日志和 hbbs/hbbr 容器日志。

## 集成 hbbs / hbbr 服务器管理

本功能配套使用本项目维护的 [`databk/rustdesk-server`](https://hub.docker.com/r/databk/rustdesk-server) 镜像（与标准 RustDesk 客户端协议兼容，并在原版开源 `hbbs`/`hbbr` 基础上内置 `/v1` 管理 API）。Console 通过 `hbbs` 的管理 API 集中管理节点状态、中继会话、实时日志、运行配置与封禁规则；`hbbr` 通过出站 WebSocket 自动注册到 `hbbs` 并由其代理，因此 Console 只需要**一个地址和一个令牌**，不需要每台节点装 agent，也不需要挂载 Docker socket。

### 使用 Compose 的 `server` profile

在 `.env` 中设置：

```dotenv
COMPOSE_PROFILES=server
RUSTDESK_RELAY_ADDRESS=relay.example.com:21117
SERVER_MANAGEMENT_TOKEN=至少32位随机字符串
```

然后：

```bash
docker compose up -d
```

这会额外启动两个容器：

- **hbbs**：启用管理 API（`RD_MANAGEMENT_BIND=0.0.0.0:21120`），密钥、`db_v2.sqlite3` 和管理数据保存在 `./data/server`。
- **hbbr**：通过 `ws://hbbs:21120/v1/control` 注册，数据保存在 `./data/server-relay`。

### 在 Console 中填写服务器管理

登录后进入 **设置 → 服务器管理连接**（Settings → Server Management）：

| 字段 | Compose 部署建议值 |
| --- | --- |
| 管理地址（hbbs URL） | `http://hbbs:21120` |
| 管理令牌 | 与 `.env` 中的 `SERVER_MANAGEMENT_TOKEN` 相同 |
| 节点 ID | 该 hbbs 节点的标识 |
| 节点名称 | 仅用于界面显示，可自定义 |

说明：

- 地址为空时，服务器管理功能处于禁用状态。
- 如果修改了令牌，必须同时更新 `.env` 中的 `SERVER_MANAGEMENT_TOKEN` 并重启 hbbs/hbbr，否则两边凭据不一致。
- 中继节点 ID 不要与主节点 ID 重复。即使重复，Console 也会把它显示为该节点的 `hbbr` 服务，但建议明确区分。
- 服务端版本需要包含管理 API（高于 `1.0.1`）。
- 设备清单统一来自客户端的 API 心跳，服务器管理不再重复显示 hbbs 的临时注册列表。设备列表会用 hbbs `GET /v1/peers` 的 `ip` 字段补全原本为空的 `info.ip`；全局设备列表还会返回 `diagnostics`，比对 hbbs 在线注册与 Console 心跳，分别列出“hbbs 在线但 Console 无心跳”“Console 在线但 hbbs 未注册”和“仅存在于 hbbs 的设备”。这些字段只用于提示异常，`is_online`、分组、策略和设备归属仍以 Console 心跳为准；被禁用的设备本来就不会出现在 hbbs 在线列表中。升级前如需核对，也可比较设备列表（`GET /api/peers`）与 hbbs 管理 API 的 `GET /v1/peers`。
- **升级前置条件**：`rustdesk-console-web` 必须先于或同时于后端升级，以移除服务器管理页的“注册设备”页签。只升级后端而继续使用旧前端时，该页签仍会请求已移除的 `GET /api/servers/:node/peers` 并收到 404。

### 端口

| 端口 | 协议 | 用途 | 是否对公网开放 |
| --- | --- | --- | --- |
| `21115` | TCP | NAT 类型测试 | 按需 |
| `21116` | TCP/UDP | ID 注册与心跳 | 是 |
| `21117` | TCP | 中继 | 是 |
| `21118` | TCP | WebSocket（ID） | 通常仅内网/反代 |
| `21119` | TCP | WebSocket（中继） | 通常仅内网/反代 |
| `21120` | TCP | hbbs 管理 API | **否**，仅 Compose 内网 |

生产环境建议：

- 在 `21114` 前放 HTTPS 反向代理，不要让明文登录暴露在公网。
- `21120` 不要发布到宿主机。
- 启用自动更新时请保持固定宿主机端口映射（不要使用随机动态端口 `-P`）；旧版 `1.12.x` 启用 Compose 配置指纹校验时修改端口映射会触发配置漂移。
- 受控更新器不会启动、停止或升级 hbbs/hbbr。

### 从旧版布局迁移

早期 Compose 定义把 `/data` 挂载到容器，但镜像实际把 `/root` 作为工作目录和 HOME，密钥、对等端数据库可能留在容器可写层。直接重建容器可能永久丢失节点身份。

迁移前务必：

1. 安排维护窗口；
2. **不要**先执行 `up`、`down`、`rm`、镜像升级或容器清理；
3. 保留原容器和原镜像，直到验证完成；
4. 备份时同时复制 `/root` 与 `/data`，SQLite 还要复制 `-wal`、`-shm`、`-journal` 文件；
5. 备份包含私钥和凭据，必须妥善保管。

完整命令和校验脚本见 [Server management → Migrating an existing server profile](docs/server-management.md#migrating-an-existing-server-profile)。

## 网页远控（Web 客户端）

网页远控由 Console 发放短期授权，再通过透明 WebSocket 网关连接现有 hbbs/hbbr。网关不解密密码、画面、聊天或文件内容。

启用步骤概要：

1. 超级管理员登录 Console；
2. 进入 **设置 → 网页客户端**（Settings → Web Client）；
3. 填写 Console 后端连接 `hbbs`/`hbbr` 的 WebSocket 地址（支持 `ws://` 或 `wss://`，同 Docker 网络直接填 `ws://hbbs:21118` 与 `ws://hbbr:21119`，本机同网亦可自动探测）和服务器公钥（`id_ed25519.pub`）；允许的来源留空会自动继承通用设置里的站点前端地址，也可按需填写多个来源或本机 `http://localhost`；
4. 给角色分配 `web_client.connect`，文件传输再加 `web_client.file_transfer`；
5. 确保外层反向代理将 `/api/web-client/socket` 的 WebSocket Upgrade 转发到 Console（无需再单独公开 `/ws/id`、`/ws/relay`）；
6. （可选安全加固）如需防止用户绕过 Console 权限直连服务器，关闭 21118/21119 对公网的浏览器直通旁路。

详细字段、角色范围、审计边界和 Nginx 示例见：

- [网页远控的角色授权与审计](docs/web-client-integration.zh-CN.md)
- [Web 客户端网关部署说明](deploy/web-client-gateway/README.zh-CN.md)

> 仅填写设置表单不够，反向代理必须正确转发 WebSocket。只完成设置表单会导致连接失败。

## 系统更新

管理员在 **系统更新**（System update）中触发更新。更新器会把后端和前端更新到一对兼容的官方稳定版本；已经是目标版本的组件不会重复更新。启动时不会自动升级。

支持受控更新的部署：

- Linux Docker 部署（要求 Docker Engine API `1.41+`，在 `.env` 中设置 `COMPOSE_PROFILES=updater` 启用独立 `updater` 容器；支持通过 Docker Compose、群晖 Container Manager、Portainer、fnOS 等方式运行；要求后端、前端与 `updater` 使用官方在线镜像源的 `:latest` 镜像、固定端口映射且非 `--rm` 或 Swarm/Kubernetes 编排）
- 标准 Linux + systemd 安装（`install-linux.sh`）

其他部署（默认两容器无 `updater` profile、禁外网或私有镜像仓库、直接运行可执行文件、源码、Windows/macOS）使用手动更新，并在启动前执行数据库迁移。

### 更新做了什么

1. 校验正在运行的后端/前端/`updater` 容器、持久化挂载、官方 manifest 和镜像 SHA-256 digest（Linux systemd 同时校验受控配置文件哈希）；
2. 下载并验证目标版本；
3. 进入维护模式，阻止新的业务请求和后台写入；
4. 备份数据库和业务文件；
5. 切换版本并执行目标版本的迁移；
6. 启动并验证；失败时在可恢复的前提下回滚。

### 注意事项

- 更新前仍建议自行做一次可验证的备份。
- MySQL 备份需要应用 schema 的读取/恢复权限；密码通过受保护的 option file 传递，不会出现在命令行。
- 更新不会执行项目级 `down`、不会删除 volume、不会升级 MySQL、不会改动 hbbs/hbbr。
- 业务 API 容器永远不挂载 `/var/run/docker.sock` 和 `updater-state`，仅可选的 `updater` 容器和临时更新任务容器挂载 Docker socket。需要注意：挂载 `/var/run/docker.sock` 仍等同于宿主机容器管理权限（即使未开 `privileged`），请保护好部署目录、`.env` 和管理员凭据；不允许容器访问 Docker socket 的环境请保持 `updater` 关闭并改用手动更新。
- Docker 新 `updater` profile 自动更新默认仅保留最近 `3` 次已完成更新的备份（旧版 `1.12.x` 布局未设置 `SYSTEM_UPDATE_BACKUP_RETENTION` 时保留原有无限留存行为；活动任务和 `recovery_required`/`failed`/`rolled_back` 恢复材料永不自动清理）。
- 提交时同步本机 `:latest` 标签仅在后续重建复用已同步本机缓存时避免回退；外部主动拉取（如 `docker compose pull` / `--pull always`）、缓存清理、迁移宿主机或 GitOps 声明式重新部署不在本机缓存保证范围内。
- 如果出现 `recovery_required`，不要删除锁、清理维护标记或替换数据来"绕过"。Linux 使用 `sudo rustdesk-console-recover JOB_UUID`；Docker（`updater` profile）使用对应版本的后端镜像挂载 `/data`、项目的 `updater-state`/`updater-ipc`/`updater-maintenance` 卷（通常带 `<项目名>_` 前缀，可通过 `docker volume ls` 确认）及 `/var/run/docker.sock`，并传入 `-e SYSTEM_UPDATE_STATE_DIR=/var/lib/rustdesk-console-updater/state --system-update-mode=recover --job-id=JOB_UUID`。

完整说明见 [Managed system updates](docs/system-update.md)。

## 数据备份与恢复

### SQLite

默认数据库文件：

```text
data/rustdesk-console.db
```

备份步骤：

1. 停止后端写入（最好停止服务）；
2. 复制 `rustdesk-console.db`；
3. 如果存在 `rustdesk-console.db-wal`、`-shm`、`-journal`，一并复制；
4. 同时备份 `DATA_DIR` 中的业务文件（头像、Nexus 构建产物等）。

也可以在服务运行时使用 SQLite 的在线备份 API，但不要直接复制正在写入的数据库文件。

### MySQL

使用常规的一致性备份工具导出应用 schema，并同时备份 `DATA_DIR` 中的业务文件。恢复前先在测试环境验证备份可用。

### 恢复

- 手动部署：停止服务 → 恢复数据库和业务文件 → 执行 `migrate` → 启动服务 → 用 `show-migrations` 确认没有待执行迁移。
- 受控更新：使用更新器保留的备份和恢复流程，不要用旧快照覆盖已经确认提交后的新写入。
- 迁移到新机器：保持 `DATA_DIR` 内容完整，同时带走 `.env`、Compose 文件和密钥即可。

### 数据库迁移

服务启动前如果有未执行的迁移，应用会拒绝启动。手动部署的流程：

```bash
# 源码部署
node dist/main.js migrate
node dist/main.js show-migrations

# 独立可执行文件
./rustdesk-console migrate
./rustdesk-console show-migrations
```

多副本共享 MySQL 时，先单独运行一次迁移，再给所有副本设置 `DB_MIGRATE_ON_START=0`。详见 [Database migrations](docs/database-migrations.md)。

## 反向代理与 HTTPS

生产环境建议至少做到：

- 用 Nginx/Caddy/Traefik 在 `21114` 前终止 TLS；
- 强制 HTTPS；
- 保留 `Host`、`X-Forwarded-For`、`X-Forwarded-Proto`；
- 为 `/api/web-client/socket` 转发 WebSocket Upgrade；
- 不要缓存 API 和 WebSocket；
- 不要把 `21120`、`21118`、`21119` 直接暴露给公网。

Nginx 的最小示例（仅示意，请按实际域名和路径调整）：

```nginx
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

        # 网页远控 WebSocket
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
    }
}
```

并在 `http` 块中定义：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}
```

> Console Web 的 Docker Nginx 以及 **v1.8.1+** 官方原生前端二进制均已包含 `/api/web-client/socket` 的 WebSocket Upgrade 转发；如果仍在使用低于 v1.8.1 的旧版原生前端二进制，则需要外层代理直接把 `/api/web-client/socket` 转到 Console 后端，并保留原始 `Origin`。

## 常见问题

### 1. 浏览器打不开 `21114`

- 确认 `docker compose ps` 中前端容器是 `running`；
- 确认防火墙/安全组放行 `21114`；
- 检查 `docker compose logs rustdesk-console-web`；
- 如果改了端口映射，确认 `docker-compose.yml` 中 `21114:80` 没有被覆盖。

### 2. 登录提示用户名或密码错误

- 如果尚未初始化，请先访问 `http://服务器IP:21114/setup` 创建超级管理员；
- 数据库已经存在时，修改 `.env` 不会重置已有账号密码。

### 3. 设备列表为空或设备离线

- 客户端必须把 ID 服务器指向你的 hbbs；
- 检查 `21116` TCP/UDP 是否放行；
- 检查 hbbs 日志和设备心跳；
- 确认设备没有被禁用，且当前账号的角色范围包含该设备组。

### 4. 服务器管理保存失败 / 显示禁用

- Compose 内部地址应填 `http://hbbs:21120`，不是公网地址；
- 令牌至少 32 位，且与 `SERVER_MANAGEMENT_TOKEN` 完全一致；
- 修改令牌后要重启 hbbs/hbbr；
- 确认 hbbs 版本包含管理 API。

### 5. 中继节点不显示

- 检查 hbbr 是否能通过 `ws://hbbs:21120/v1/control` 注册；
- 检查 `RD_RELAY_ID` 是否与主节点 ID 冲突；
- 服务端 `1.1.0` 只接受 WebSocket URL；`1.1.1+` 也接受 `http://` / `https://` 并自动转换；
- 查看 hbbs 和 hbbr 两边的日志。

### 6. 无法触发系统更新

- Docker 部署需在 `.env` 中启用 `COMPOSE_PROFILES=updater`（或 `server,updater`）启动独立 `updater` 容器，确保 `/data` 持久化挂载正常、容器未启用 `--rm` 且使用固定宿主机端口，且前后端及 `updater` 镜像来自官方在线源（Docker Hub、GHCR 或阿里云 ACR）的 `:latest` 稳定发行版（`:nightly` 构建、禁外网环境和私有镜像仓库不支持界面在线自动更新）；
- 标准 Linux 部署需通过官方 `install-linux.sh` 安装并保持 `/etc/rustdesk-console/` 配置文件指纹一致；
- 使用 MySQL / MariaDB 时需显式设置 `SYSTEM_UPDATE_MYSQL_EXCLUSIVE_SCHEMA=true` 以确认应用独占该 schema。

### 7. 升级后服务无法启动

- 通常是有待执行的数据库迁移；
- 先恢复备份，再按 [数据库迁移](#数据库迁移) 执行一次 `migrate`；
- 不要用 `synchronize: true` 或删除数据库来绕过迁移。

### 8. 网页远控连接失败

- 必须使用 HTTPS，并在设置中填写浏览器实际访问的完整 origin；
- 反向代理必须转发 `/api/web-client/socket` 的 WebSocket Upgrade；
- 用户角色必须包含 `web_client.connect`，文件传输还要 `web_client.file_transfer`；
- 当前实现适用于单 Console 实例，多实例需要会话亲和性；
- 重启 Console 会关闭现有网页会话。

### 9. 忘记管理员密码

- 已配置 SMTP：使用登录页的"忘记密码"；
- 未配置 SMTP：由部署管理员按运维流程处理，数据库中只有 bcrypt 哈希，不能反查原密码；
- 不要为了重置密码直接删除 `data/`，那会丢失全部业务数据。

### 10. 如何切换中文界面

登录页和登录后的页面右上角都有语言菜单，选择 **简体中文** 即可。切换后如果某个词仍然不易理解，可以对照[界面菜单对照](#界面菜单对照)或切回 English 查看原始字段名。

请不要用浏览器自动翻译登录、令牌、密钥等配置页面，以免把字段含义翻译错；需要时直接切换界面语言更可靠。

## 目录与文件

### Compose 部署

| 路径 / 卷 | 用途 |
| --- | --- |
| `data/` | SQLite 数据库、头像、构建产物等业务文件，属主为 UID/GID `1000` |
| 卷 `updater-state`（`/var/lib/rustdesk-console-updater`） | 仅 `updater` 与更新任务容器挂载的 root 私有目录（`0700`），存放计划、任务记录和恢复备份 |
| 卷 `updater-ipc`（`/run/rustdesk-console-updater`） | 受限 Unix socket（`0660`，GID `1000`），后端容器只读挂载 |
| 卷 `updater-maintenance`（`/var/lib/rustdesk-console-maintenance`） | 持久化维护栅栏文件，后端容器只读挂载 |
| `data/server/` | hbbs 密钥、`db_v2.sqlite3`、管理数据 |
| `data/server-relay/` | hbbr 数据和黑名单文件 |
| `.env` | 部署配置，包含密钥，权限设为 `600` |

### 标准 Linux 安装

| 路径 | 用途 |
| --- | --- |
| `/opt/rustdesk-console/releases/` | 不可变的 release 包 |
| `/opt/rustdesk-console/current-*` | 受控版本链接 |
| `/etc/rustdesk-console/` | 受保护配置和安装记录 |
| `/var/lib/rustdesk-console/` | 业务数据 |
| `/var/lib/rustdesk-console-updater/` | 更新日志、备份和任务链接 |
| `/var/lib/rustdesk-console-maintenance/` | 维护栅栏 |
| `/run/rustdesk-console-updater/` | 更新器 socket |

固定服务：

- `rustdesk-console-backend.service`
- `rustdesk-console-web.service`
- `rustdesk-console-updater.service`
- `rustdesk-console-update-job@.service`

## 相关文档

| 文档 | 内容 | 语言 |
| --- | --- | --- |
| [README](README.md) | 项目概览与快速开始 | English |
| [Server management](docs/server-management.md) | hbbs/hbbr 管理、拓扑、迁移 | English |
| [Managed system updates](docs/system-update.md) | 自动更新、备份、恢复 | English |
| [Database migrations](docs/database-migrations.md) | SQLite/MySQL 迁移 | English |
| [Clone isolation](docs/clone-isolation.md) | 克隆客户端隔离 | English |
| [Deleted devices (tombstones)](docs/device-tombstones.md) | 已删除设备、墓碑字段与恢复流程 | English |
| [User groups API](docs/user-groups-api.md) | 用户组 API 契约 | English |
| [网页远控的角色授权与审计](docs/web-client-integration.zh-CN.md) | Web 客户端授权与审计 | 简体中文 |
| [Web 客户端网关部署](deploy/web-client-gateway/README.zh-CN.md) | Nginx 与旁路处理 | 简体中文 |
| [CONTRIBUTING](CONTRIBUTING.md) | 开发与提交规范 | English |

## 贡献与许可

- 开发环境、代码风格和提交规范见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/)。
- 安全问题请使用 [GitHub Security Advisory](https://github.com/databk/rustdesk-console/security/advisories/new)，不要公开提交 Issue。
- 本手册如有错误或遗漏，欢迎提交 Issue 或 PR。

本项目使用 [AGPL-3.0](LICENSE) 许可证。

---

<p align="center">
  <strong>Built with ❤️ using NestJS | Data Block</strong>
</p>

# 独立系统安装包（Debian / 群晖 / 飞牛）

[English](README.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](../docs/guide.zh-CN.md)

本目录用于为**飞牛 fnOS**、**Debian 系 Linux** 和**群晖 Synology DSM 7** 构建独立的 RustDesk Console 系统安装包。每个安装包都内置了 RustDesk Console 后端和官方 Web 前端，**不包含** `hbbs` 或 `hbbr`。

> [!TIP]
> 所有安装包默认监听 HTTP `21114` 端口。首次安装完成后，打开 `http://<主机>:21114/setup` 创建第一个管理员账号，随后即可在 `http://<主机>:21114/` 登录使用。

---

## 安装包一览

| 目标平台 | 架构 | 安装包文件名 |
| :--- | :--- | :--- |
| **飞牛 fnOS 原生版** | `x86`, `arm` | `rustdesk-console-fnos-native-<arch>-<version>.fpk` |
| **飞牛 fnOS Docker 版** | `all`（支持 `x86_64` 与 `aarch64` 镜像） | `rustdesk-console-fnos-docker-<version>.fpk` |
| **Debian / iNextOS / Armbian** | `amd64`, `arm64` | `rustdesk-console_<version>_<arch>.deb` |
| **群晖 Synology DSM 7.2+** | `x86_64`, `armv8` | `rustdesk-console-<arch>-<version>-0001.spk` |

- **组合版本号（`<version>`）**：`<version>` 由后端和前端版本号组合而成（稳定版为 `<后端版本>-<前端版本>`，Nightly 为 `<后端版本>-<前端版本>.<YYYYMMDD>`），不是单个组件的版本号。
- **官方前端文件**：打包流程不会从源码重新编译前端，而是直接下载官方前端的 GitHub Release 压缩包（稳定版为 `rustdesk-console-web-1.10.0.tar.gz`，Nightly 为 `rustdesk-console-web-nightly.tar.gz`），校验其 SHA-256，并核对 `release-metadata.json` 里的前端版本和源码提交是否一致。
- **固定版本的 fnOS Docker 镜像**：构建 fnOS Docker 包时，CI 会把官方后端和前端镜像标签解析为固定版本的镜像摘要（SHA-256），核对 OCI revision 与对应组件提交一致后再写入 Compose 模板；过程中不在本地构建镜像，也不包含 `hbbs`/`hbbr` 服务。
- **本地构建要求**：本地构建需要手动传入带 SHA-256 摘要的镜像地址，并通过 `extract-frontend.sh` 提取前端文件（前端镜像内置的 `dist/` 静态文件与 Release 压缩包完全一致）。

### 下载与校验（所有平台通用）

1. 打开 [GitHub Releases](https://github.com/databk/rustdesk-console/releases)，找到对应版本的安装包发布标签：
   - **稳定版**：`packages-<后端>-<前端>`（例如 `packages-1.15.0-1.10.0`）
   - **Nightly**：`packages-nightly`
2. 从同一发布页下载匹配平台与 CPU 架构的安装包，并同时下载 `SHA256SUMS` 到同一目录。
3. 安装前先校验文件完整性：

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

确认输出中包含 `<你的安装包文件名>: OK` 再继续安装。

---

## 各平台安装与路径说明

### Debian / iNextOS / Armbian（`.deb`）

| 项目 | 说明 |
| :--- | :--- |
| **包名** | `rustdesk-console` |
| **架构** | `amd64`、`arm64`（最低要求 `glibc 2.36`） |
| **后端程序** | `/usr/lib/rustdesk-console/backend/rustdesk-console`（SEA） |
| **前端资源** | `/usr/lib/rustdesk-console/public/` |
| **systemd 服务** | `rustdesk-console.service` |
| **配置文件** | `/etc/rustdesk-console/backend.env`（Debian 配置文件，升级时保留） |
| **数据目录** | `/var/lib/rustdesk-console` |
| **运行账号** | `rustdesk-console`（独立用户与用户组） |

- **系统依赖**：需要 `libc6 (>= 2.36)`、`libstdc++6`、`libatomic1` 和 `ca-certificates`。
- **安装与启动**：安装脚本会自动创建服务账号和数据目录，并在 `backend.env` 缺少或未填写 `JWT_SECRET` 时自动生成随机密钥。systemd 服务启动前会通过 `ExecStartPre` 自动运行 `rustdesk-console migrate`。
- **升级与卸载**：升级时会保留你对配置文件的修改。常规 `apt remove` 会保留数据和配置；执行 `apt purge` 则会一并删除 `/var/lib/rustdesk-console`、`/etc/rustdesk-console` 以及服务账号。

**分步安装与运维：**

1. **安装 `.deb` 包**（将文件名替换为实际下载的版本与架构，`amd64` 或 `arm64`）：

   ```bash
   sudo apt update
   sudo apt install ./rustdesk-console_1.15.0-1.10.0_amd64.deb
   ```

   安装完成后，在浏览器打开 `http://<主机IP>:21114/setup` 创建第一个管理员账号。

2. **查看服务状态与实时日志**：

   ```bash
   sudo systemctl status rustdesk-console
   sudo journalctl -u rustdesk-console -f
   ```

3. **修改配置并重启服务**：

   ```bash
   sudo nano /etc/rustdesk-console/backend.env
   sudo systemctl restart rustdesk-console
   ```

4. **升级版本**：下载并校验新版 `.deb` 后直接覆盖安装（会保留原有配置与数据，并在启动前自动执行数据库迁移）：

   ```bash
   sudo apt install ./rustdesk-console_<新版本>_<架构>.deb
   ```

5. **卸载**：

   ```bash
   # 卸载程序，保留 /etc/rustdesk-console 与 /var/lib/rustdesk-console
   sudo apt remove rustdesk-console

   # 彻底卸载程序、配置、数据目录及服务账号
   sudo apt purge rustdesk-console
   ```

### 群晖 Synology DSM 7.2+（`.spk`）

| 项目 | 说明 |
| :--- | :--- |
| **套件名** | `rustdesk-console` |
| **架构** | `x86_64`、`armv8` |
| **最低 DSM 版本** | `7.2-60085` |
| **前置依赖** | 在套件中心安装并启用 `Node.js_v26`（`pkg_min_ver=26.13.1-2010`） |
| **运行时** | `/var/packages/Node.js_v26/target/usr/local/bin/node`（应用位于 `share/rustdesk-console`） |
| **配置文件** | `${SYNOPKG_PKGVAR}/backend.env` |
| **数据目录** | `${SYNOPKG_PKGVAR}`（通常为 `/var/packages/rustdesk-console/var`） |
| **日志与 PID** | `${SYNOPKG_PKGVAR}/rustdesk-console.log` 与 `${SYNOPKG_PKGVAR}/rustdesk-console.pid` |

- **原生模块编译**：生产依赖在 `node:26-bookworm` 构建容器内安装，`sqlite3` 也会在该环境中从源码重新编译，避免预编译文件依赖更高版本的 glibc。
- **安装与权限**：请先在套件中心安装并启用 `Node.js_v26`，再手动上传安装 `.spk`。套件脚本通过 `conf/privilege` 以非特权套件账号运行，首次安装或升级时会自动补齐默认配置并生成随机 `JWT_SECRET`。
- **启停控制与 DSM 集成**：启动脚本直接读取环境变量配置（不执行脚本语法），先运行 `migrate` 再启动 Node 后端并维护 PID 文件；停止时先发送 `TERM` 信号，超时后再发送 `KILL`。状态检查遵循 DSM 退出码规范（`0` 运行中、`1` 残留失效 PID、`3` 未运行、`4` 未知、`150` 套件损坏），同时通过 `app/config` 和 `app/rustdesk-console.sc` 注册桌面快捷入口及 `21114` 防火墙端口规则。

**分步安装与运维：**

1. **安装并启用 `Node.js_v26`**：打开群晖 DSM **套件中心**，搜索并安装 `Node.js_v26`（`26.13.1-2010` 及以上版本），确认其状态为**已运行**。
2. **手动安装 `.spk`**：在**套件中心**点击**手动安装**，选择与 NAS CPU 架构对应的 `.spk`（Intel/AMD 机型选 `x86_64`，ARM64 机型选 `armv8`）并按向导完成安装。
3. **完成首次初始化**：在浏览器访问 `http://<NAS-IP>:21114/setup`（或点击 DSM 桌面上的 **RustDesk Console** 快捷图标），创建第一个管理员账号。
4. **修改配置与查看日志（通过 SSH）**：配置文件位于 `/var/packages/rustdesk-console/var/backend.env`，日志位于 `/var/packages/rustdesk-console/var/rustdesk-console.log`。修改 `backend.env` 后，可在**套件中心**重启套件，或通过 SSH 执行：

   ```bash
   sudo vi /var/packages/rustdesk-console/var/backend.env
   sudo synopkg restart rustdesk-console
   sudo tail -n 100 -f /var/packages/rustdesk-console/var/rustdesk-console.log
   ```

5. **升级版本**：下载并校验新版 `.spk`，再次通过**套件中心 → 手动安装**上传覆盖即可。升级会保留 `/var/packages/rustdesk-console/var` 下的 `backend.env` 和数据，并在启动时自动执行数据库迁移。

### 飞牛 fnOS 原生版（`.fpk`）

| 项目 | 说明 |
| :--- | :--- |
| **平台** | `x86`、`arm` |
| **后端程序** | `${TRIM_APPDEST}/backend/` 下的 SEA 可执行文件 |
| **前端资源** | `${TRIM_APPDEST}/public/` 下的静态文件 |
| **配置文件** | `${TRIM_PKGETC}/backend.env` |
| **数据目录** | `${TRIM_PKGVAR}` |
| **日志与 PID** | `${TRIM_PKGVAR}/rustdesk-console.log` 与 `${TRIM_PKGVAR}/rustdesk-console.pid` |

- **独立运行与默认配置**：以独立的 `rustdesk-console` 账号运行，默认设置 `PUBLIC_DIR=${TRIM_APPDEST}/public`、`DATA_DIR=${TRIM_PKGVAR}`、`DB_TYPE=sqlite`、`HOST=0.0.0.0` 和 `PORT=${TRIM_SERVICE_PORT}`，无需系统预装 Node.js、`curl` 或 `wget`。
- **安装与启停**：安装、升级脚本以及 `cmd/main` 会在缺少配置时自动创建私有配置文件并生成随机 `JWT_SECRET`；启动前自动运行 `migrate`，`cmd/main` 通过 PID 文件实现 `start`、`stop` 和 `status`，停止时先发 `TERM`，超时后再发 `KILL`。

**分步安装与运维：**

1. **下载并校验**：下载匹配 NAS CPU 架构（`x86` 或 `arm`）的 `rustdesk-console-fnos-native-<arch>-<version>.fpk` 与 `SHA256SUMS`，并完成校验。
2. **通过应用中心安装**：打开飞牛 fnOS **应用中心** → **手动安装**，上传该 `.fpk` 文件并确认安装（本地未签名包）。
3. **完成首次初始化**：在浏览器打开 `http://<NAS-IP>:21114/setup`（或从飞牛桌面快捷入口打开），创建第一个管理员账号。
4. **修改配置与查看日志**：配置文件位于 `${TRIM_PKGETC}/backend.env`，运行日志位于 `${TRIM_PKGVAR}/rustdesk-console.log`。修改 `LOG_LEVEL` 或 `TRUSTED_PROXY` 等配置后，在**应用中心**重新启动 **RustDesk Console** 即可生效（`PUBLIC_DIR`、`DATA_DIR`、`HOST`、`PORT` 和 `DB_TYPE=sqlite` 由应用启动脚本统一管理）。
5. **升级版本**：下载并校验新版 `.fpk`，再次通过**应用中心 → 手动安装**上传安装。升级会保留原有配置和 `${TRIM_PKGVAR}` 中的数据，并在启动时自动执行数据库迁移。

### 飞牛 fnOS Docker 版（`.fpk`）

| 项目 | 说明 |
| :--- | :--- |
| **平台** | `all` |
| **Compose 项目** | `rustdesk-console`（通过 `config/resource` 指向 `app/docker/docker-compose.yaml`） |
| **容器名** | `rustdesk-console-fnos` 与 `rustdesk-console-web-fnos` |
| **镜像** | 发布时锁定 SHA-256 摘要的官方后端与前端镜像，运行时拉取 |
| **端口映射** | 前端容器 `${TRIM_SERVICE_PORT}:80`，后端内部监听 `3000` |
| **配置文件** | `${TRIM_PKGETC}/backend.env`（权限 `0600`，自动生成随机 `JWT_SECRET`，作为 Compose `env_file`） |
| **数据挂载** | `${TRIM_PKGVAR}:/data` |
| **内部反代** | 前端容器通过 `http://backend:3000` 访问后端 |

- **启停管理**：Compose 项目由 fnOS 统一管理，`cmd/main` 对 `start`/`stop` 立即返回，只有两个容器都在运行时才报告状态正常。
- **默认行为**：后端默认开启 `TRUSTED_PROXY=true`，在 `/data` 中保存 SQLite 数据并在启动时自动执行迁移；不在本地构建镜像，也不包含 `hbbs`/`hbbr` 容器。

**分步安装与运维：**

1. **确认 Docker 服务正常**：先在 fnOS 中确认 Docker 服务已启用并运行，且设备可从 Docker Hub 拉取官方镜像。
2. **下载并手动安装**：下载 `rustdesk-console-fnos-docker-<version>.fpk` 并校验 SHA-256，打开 fnOS **应用中心** → **手动安装**上传 `.fpk`。首次启动时会自动拉取发布时锁定的官方前后端镜像。
3. **完成首次初始化**：等待 `rustdesk-console-fnos` 与 `rustdesk-console-web-fnos` 两个容器均启动完成后，访问 `http://<NAS-IP>:21114/setup` 创建第一个管理员账号。
4. **修改配置与查看日志**：配置文件位于 `${TRIM_PKGETC}/backend.env`（可调整 `LOG_LEVEL`、`DB_LOG`、`DB_SLOW_QUERY_MS` 等参数；`DB_TYPE=sqlite`、`PORT=3000` 和 `TRUSTED_PROXY=true` 已在 Compose 模板中设定），修改后在**应用中心**重启应用即可。日志可在 fnOS 的 Docker 应用中查看，或通过 SSH 执行 `docker logs -f rustdesk-console-fnos`。
5. **升级版本**：下载并校验新版 `rustdesk-console-fnos-docker-<version>.fpk`，再次通过**应用中心 → 手动安装**上传安装，`${TRIM_PKGVAR}` 中的数据与 `${TRIM_PKGETC}/backend.env` 均会保留。

> [!NOTE]
> `fnpack` 通过 `fnpack build --nosign` 生成未签名的 `.fpk` 文件，仅用于本地或手动安装与测试；未经有效的飞牛开发者证书签名，**不得**提交到飞牛应用商店。

---

## 静态前端托管与配置保护

后端仅在明确配置了 `PUBLIC_DIR` 时才会直接托管前端页面：

- **API 与 WebSocket 隔离**：所有 `/api` 请求（包括编码、反斜杠、路径段与大小写变体）都会直接进入 NestJS 路由，不会被静态文件或单页回退逻辑拦截。网页远控的 WebSocket 入口 `/api/web-client/socket` 直接使用内置后端网关，同源安装包无需额外配置代理。
- **回退规则**：`/assets` 下不存在的文件以及带扩展名的缺失文件直接返回 `404`；只有 `/api` 和 `/assets` 之外、无扩展名的 `GET`/`HEAD` 页面路由会回退到 `index.html`。

静态资源的缓存头与官方前端 Nginx 配置保持一致：

| `Cache-Control` | 适用资源 |
| :--- | :--- |
| `no-store` | `index.html`、`sw.js`、`system-update-health.json`、`web-client-worker.json` 及单页路由回退响应 |
| `public, max-age=31536000, immutable` | `js`、`wasm`、`css`、`png`、`jpg`、`jpeg`、`gif`、`ico`、`svg`、`woff`、`woff2`、`ttf`、`eot` |
| `no-cache` | 其他静态文件 |

各平台的环境变量文件均独立存放并限制访问权限：

| 安装包 | 配置文件路径 |
| :--- | :--- |
| **Debian** | `/etc/rustdesk-console/backend.env` |
| **群晖 Synology DSM 7** | `${SYNOPKG_PKGVAR}/backend.env` |
| **飞牛 fnOS 原生版** | `${TRIM_PKGETC}/backend.env` |
| **飞牛 fnOS Docker 版** | `${TRIM_PKGETC}/backend.env` |

> [!IMPORTANT]
> 当 `JWT_SECRET` 缺失或有效值为空（例如带引号的空值）时，安装脚本会自动生成 64 位随机十六进制密钥。请妥善保管 `backend.env`——修改 `JWT_SECRET` 会使所有已登录会话失效。升级时会保留现有 `backend.env` 且不会覆盖已有修改（若 `JWT_SECRET` 缺失或为空会自动重新生成；群晖套件还会自动补齐新增的默认配置键）。

### 常见 `backend.env` 修改示例

编辑 `backend.env` 时，**请务必保留原有的 `JWT_SECRET=...` 行不要改动或覆盖**，保存后重启服务即可生效。

- **修改监听端口或配合反向代理**（适用于 Debian `.deb` 与群晖 `.spk`）：

  ```ini
  PORT=21124
  TRUSTED_PROXY=true
  LOG_LEVEL=log
  # 保留自动生成的 JWT_SECRET=... 行，切勿删除或覆写
  ```

- **连接全新的 MySQL / MariaDB 数据库**（适用于 Debian `.deb` 与群晖 `.spk`；飞牛 `.fpk` 默认固定使用 SQLite）。修改 `DB_TYPE` 后服务只会在目标库中执行建表迁移，**不会**自动迁移原有 SQLite 中的用户和设备数据——已有实例切换后会显示为空白初始化状态，原数据仍保存在 SQLite 文件中：

  ```ini
  # 可设为 mysql 或 mariadb
  DB_TYPE=mysql
  DB_HOST=127.0.0.1
  DB_PORT=3306
  DB_USERNAME=rustdesk_console
  DB_PASSWORD=your-strong-password
  DB_DATABASE=rustdesk_console
  # 保留自动生成的 JWT_SECRET=... 行，切勿删除或覆写
  ```

---

## 版本规则与发布标签

独立安装包的版本号根据后端和前端版本自动生成，不需要单独维护版本文件。

| 通道 | `PACKAGE_VERSION` | 后端运行时版本 | `FNOS_VERSION` | Git 标签 |
| :--- | :--- | :--- | :--- | :--- |
| **稳定版** | `<后端>-<前端>`<br>（如 `1.15.0-1.10.0`） | `<后端>`<br>（如 `1.15.0`） | `<后端>-<前端修订号>`<br>（如 `1.15.0-11000`） | `packages-<后端>-<前端>`（固定发布标签，不会覆盖） |
| **Nightly** | `<后端>-<前端>.<YYYYMMDD>`<br>（如 `1.15.0-1.10.0.20261227`） | `<后端>-nightly.<YYYYMMDD>`<br>（如 `1.15.0-nightly.20261227`） | `<后端>-<YYMMDD>`<br>（如 `1.15.0-261227`） | `packages-nightly`（滚动更新预发布） |

- **版本来源**：
  - **稳定版**：来自工作流输入的 `backend_version` 和 `frontend_version`。CI 会先确认两个官方稳定版的 GitHub Release 和标签均已存在，再基于后端发布标签提交构建后端，对照标签提交核验前端 Release 压缩包，并检查两个 Docker 镜像的 revision。
  - **Nightly**：后端基础版本取自后端 `nightly` 标签提交里的 `package.json`，前端基础版本取自前端 `nightly` 压缩包里的 `release-metadata.json`。fnOS Docker 包会在准备阶段确认两个镜像的 revision 与各自 `nightly` 标签提交一致后，锁定对应的镜像摘要。
- **各处版本用途**：安装包文件名、Git 标签、Debian `Version` 和群晖 `INFO` 均使用 `PACKAGE_VERSION`；后端运行时元数据（`package.json`、`build-info.json` 与 `release-metadata.json`）使用后端运行时版本。
- **fnOS 版本编码（`FNOS_VERSION`）**：因为 `fnpack` 只接受 `x.y.z` 或 `x.y.z-r`（每段最多 6 位数字），稳定版前端版本 `a.b.c`（每段取值 `0`–`99`）按 `a * 10000 + b * 100 + c` 编码（例如 `1.10.0` → `11000`），Nightly 则使用 `<YYMMDD>`（例如 `2026-12-27` → `261227`）。
- **格式要求**：`PACKAGE_VERSION` 的每一段都是数字，由 `.`、`-` 或 `_` 分隔，且在群晖 `0`–`2147483647` 的数值范围内，可同时兼容 Debian 和群晖；`FNOS_VERSION` 针对 fnOS 单独校验。
- **标签隔离**：发布标签统一加上 `packages-` 前缀，避免系统更新器把它误判为 Console 主应用的稳定版。安装包标签系列与主应用标签相互独立，不包含 `update-manifest.json`，`packages-nightly` 也只会在完整构建通过后才更新。

---

## 校验和验证

每个构建任务都会同时上传安装包和对应的 `.sha256` 校验文件。`bundle` 任务会逐一校验这些文件、删除临时的单文件 `.sha256`、确认与 `PACKAGE_VERSION` 对应的全部 **7 个**文件名齐全，并在 `packages-bundle` 产物里生成汇总的 `SHA256SUMS`。

最终发布的 GitHub Release 包含全部 7 个安装包、`SHA256SUMS`、`packages-release.json`（记录组件版本、源码提交、镜像摘要、已校验的镜像源码提交和工作流运行信息）以及自动生成的发布说明，并关闭 `make_latest` 以免覆盖主应用的最新版本标记。

安装前可以先验证下载文件的完整性：

```bash
sha256sum --ignore-missing -c SHA256SUMS
```

---

## CI 工作流与手动构建

`.github/workflows/packages.yml` 没有 `push` 自动触发，必须运行在 `refs/heads/main` 上，仅在以下两种情况执行：

- **手动触发（`workflow_dispatch`）**：选择 `channel: stable`（需填写 `backend_version` 和 `frontend_version`）或 `channel: nightly`（可选开启 `force`）。
- **每日定时触发**：`18:00 UTC`（北京时间次日 `02:00`），在官方后端与前端 Nightly 工作流完成后自动执行 `nightly` 通道构建。

涉及特定架构原生模块或二进制文件的任务会分别在独立的 `x86_64` 与 `arm64` Runner 上构建。构建用的 Node 镜像（Debian 和 fnOS 原生 SEA 使用 `node:24-bookworm`，群晖使用 `node:26-bookworm`）定义在 `packaging/scripts/common.sh` 中，`fnpack 1.3.4` 在同一脚本中通过 SHA-256 校验和验证。若 Debian 包中任何 ELF 文件依赖了高于 `2.36` 的 glibc 符号，构建会自动报错拦截。

<details>
<summary>CI 流水线说明（<code>prepare</code>、<code>bundle</code> 与 <code>publish</code> 任务）</summary>

1. **`prepare`**：
   - 检查工作流参数，解析 Docker Hub 镜像摘要并核对 OCI revision 与组件提交一致。
   - **稳定版**：确认官方稳定版 GitHub Release 和标签存在，同时确认目标 `packages-*` 标签或 Release 尚未创建。
   - 下载并校验官方前端 Release 压缩包（`release-metadata.json` 与 GitHub 资产 SHA-256），计算 `PACKAGE_VERSION`、`FNOS_VERSION` 和发布标签。
   - **Nightly**：解析后端和前端 `nightly` 标签提交，对比上一次 `packages-nightly` 的发布元数据并确认其标签和文件完整；若后端提交及两个镜像摘要均无变化且未启用 `force`，则跳过构建。
   - 把版本、提交和固定摘要的镜像地址传递给后续构建任务；原生后端构建按指定的后端提交导出源码（不直接打包当前工作区），fnOS Docker 替换 Compose 模板中的占位符。
2. **`bundle`**：
   - 逐一验证全部 7 个单文件 `.sha256` 校验文件并清理临时校验文件，核对与 `PACKAGE_VERSION` 匹配的 7 个文件名，在 `packages-bundle` 产物中生成汇总的 `SHA256SUMS`。
3. **`publish`**：
   - 仅在所有构建和打包校验全部通过后执行。
   - 稳定版若标签或 Release 已存在则直接失败；若创建标签后发布失败，会自动清理未发布的标签和 Release，方便同版本重试。
   - Nightly 仅在全部校验通过后原地更新 `packages-nightly` 标签与预发布内容。
   - 上传 7 个安装包、`SHA256SUMS` 与 `packages-release.json`，并保持 `make_latest` 关闭。

</details>

<details>
<summary>构建环境要求与手动构建命令</summary>

### 构建依赖（Linux 构建主机）

- `bash`、`curl`、`git`、`tar`、`gzip`、`sha256sum`、`python3`
- Docker
- 构建 Debian 包需要 `dpkg-deb` 与 `readelf`（或 `objdump`）
- 构建 ARM 架构包需使用对应架构的构建主机
- `gh` 与 `jq`（仅 CI 的 `prepare` 与 `publish` 任务使用）

### 环境变量配置

构建脚本会根据 `PACKAGE_CHANNEL`、组件版本以及（Nightly 模式下的）`NIGHTLY_DATE` 自动推导 `PACKAGE_VERSION`、`PACKAGE_TAG`、`BACKEND_RUNTIME_VERSION` 与 `FNOS_VERSION`。`SOURCE_COMMIT` 用于指定 `git archive` 导出的后端提交（本地构建前如有需要请先执行 `git fetch --tags`），打包脚本和模板仍取自当前工作区。

**稳定版示例：**

```bash
export PACKAGE_CHANNEL=stable
export BACKEND_VERSION=1.15.0
export FRONTEND_VERSION=1.10.0
export BACKEND_IMAGE="databk/rustdesk-console:${BACKEND_VERSION}@sha256:<digest>"
export FRONTEND_IMAGE="databk/rustdesk-console-web:${FRONTEND_VERSION}@sha256:<digest>"
export SOURCE_COMMIT="$(git rev-parse "${BACKEND_VERSION}^{commit}")"
```

**Nightly 示例：**

```bash
export PACKAGE_CHANNEL=nightly
export NIGHTLY_DATE="$(date -u +%Y%m%d)"
export BACKEND_VERSION=1.15.0   # 所选 nightly 提交对应的 package.json 版本
export FRONTEND_VERSION=1.10.0  # 前端 release-metadata.json 中的版本
export BACKEND_IMAGE="databk/rustdesk-console:nightly@sha256:<digest>"
export FRONTEND_IMAGE="databk/rustdesk-console-web:nightly@sha256:<digest>"
export SOURCE_COMMIT="$(git rev-parse nightly^{commit})"
```

### 构建命令

```bash
# 从固定摘要的前端镜像中提取官方前端静态文件（执行一次即可）
bash packaging/scripts/extract-frontend.sh dist/frontend

# Debian
bash packaging/debian/build.sh amd64 dist/out dist/frontend
bash packaging/debian/build.sh arm64 dist/out dist/frontend

# 群晖 Synology
bash packaging/synology/build.sh x86_64 dist/out dist/frontend
bash packaging/synology/build.sh armv8 dist/out dist/frontend

# 飞牛 fnOS 原生版
bash packaging/fnos/build-native.sh x86 dist/out dist/frontend
bash packaging/fnos/build-native.sh arm dist/out dist/frontend

# 飞牛 fnOS Docker 版（无需提前提取前端）
bash packaging/fnos/build-docker.sh dist/out
```

</details>

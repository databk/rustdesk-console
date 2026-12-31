# OpenWrt 原生安装包

[English](README.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](../docs/guide.zh-CN.md)

本目录提供 OpenWrt SDK 打包定义，包含 RustDesk Console 后端、自带的独立 Node 运行时以及原生 Web 前端。安装 `luci-app-rustdesk-console` 后，会在 LuCI 中新增 **服务 → RustDesk Console**（Services → RustDesk Console）配置页。

安装包**不会**安装 `hbbs`/`hbbr`，也不会改动路由器原有的网络、DHCP、DNS、防火墙或 `uhttpd` 配置。本方案部分回应了 [issue #287](https://github.com/databk/rustdesk-console/issues/287)；稳定版自动发布与更多包架构支持仍在后续计划中。

---

## 已测目标与资源占用

| 目标环境 | 包格式 | 验证范围 |
| :--- | :--- | :--- |
| **OpenWrt 25.12.6 / `x86_64`** | APK | 真实虚拟机安装、`procd`、浏览器登录、服务重启、LuCI 保存并应用 |
| **OpenWrt 25.12.6 / `aarch64_generic`** | APK | 完整 QEMU 虚拟机、`procd`、HTTP 登录、服务重启、整机重启与数据持久保存 |
| **ARM64 实体硬件 / 其他 ARM64 包架构 / 24.10** | APK / IPK | 尚未测试 |

- **测试环境**：上述两个测试环境均分配了 `1 GiB` 内存。
- **磁盘与内存占用**：安装后大约占用 `184 MiB` 磁盘空间，空闲状态下后端常驻内存（RSS）约 `170 MiB`。
- **仅供参考**：以上仅为实测参考值，不代表最低内存要求或负载上限。

---

## 安装与配置

### 1. 安装前检查与 APK 安装

- **校验未签名 APK**：如果使用本地构建的未签名软件包，在使用 `--allow-untrusted` 前，请先核对 APK 的 SHA-256 与构建输出一致。
- **先预览再安装**：先执行 `--simulate`，在安装前先预览将要安装和变更的软件包；安装 Console 时切勿顺带执行全系统批量升级。
- **核对设备架构**：先查看 `/etc/apk/arch`，只安装对应目标 SDK 编译的软件包。`aarch64_generic` 的 APK 不能用于 `aarch64_cortex-a53`，切勿强行绕过包管理器的架构检查。

在 OpenWrt 25.12 上，将匹配的软件包放到当前目录且官方依赖源可用时执行：

```sh
apk update
apk --allow-untrusted add --simulate ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk
apk --allow-untrusted add ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk
```

安装会自动创建专用系统账号 `rustdesk-console`，并将 UCI 默认设为 `enabled=0`，避免 OpenWrt 安装完成后自动启动服务。

### 2. 在局域网启用并完成初始化

Web 前端在配置之前默认仅绑定环回地址。将 `bind_addr` 设为路由器的局域网 IP，启用并启动服务后，尽快访问 `http://<路由器IP>:21114/setup` 创建第一个管理员账号：

```sh
uci set rustdesk-console.main.bind_addr='192.168.1.1'
uci set rustdesk-console.main.enabled='1'
uci commit rustdesk-console
/etc/init.d/rustdesk-console start

# 检查服务状态与启动日志
/etc/init.d/rustdesk-console status
logread -e rustdesk-console
```

首次启动会自动在 `/etc/rustdesk-console/credentials` 生成 JWT 密钥（仅 root 可读写，权限 `0600`）。

> [!NOTE]
> 请勿将未加密的 `21114` 端口直接暴露在 WAN 口。建议保持监听局域网接口，或在其前面部署 HTTPS 反向代理。

### 3. 端口、存储与运行限制

| 项目 | 默认值与行为 |
| :--- | :--- |
| **Web 前端端口** | `21114`（可配置；未设置 `bind_addr` 前仅监听环回地址；注意避免端口冲突） |
| **后端 API** | `127.0.0.1:21120`（可配置；后端支持通过 `HOST` 指定监听地址；注意避免端口冲突） |
| **凭据文件** | `/etc/rustdesk-console/credentials`（首次启动生成，仅 root 可读写，权限 `0600`） |
| **数据目录** | `/srv/rustdesk-console`（归属 `rustdesk-console` 账号，持久保存在根文件系统，不放在 `/var -> /tmp`） |
| **外部存储** | 可配置到 `/mnt` 或 `/opt` 下的持久化目录——启用前请确认已正确挂载，切勿使用临时内存文件系统 |
| **`procd` 保护** | 默认将 JS 堆内存限制在 `128 MiB`（非总 RSS 上限）、降低进程优先级、限制崩溃重试次数，并在提供服务前执行数据库迁移 |
| **重启前的临时备份副本** | 每次重启前会把已停止的 SQLite 数据库及日志文件复制到 `pre-migration/`（仅保留一份重启前的临时备份副本，不能替代日常历史备份） |

### 4. 备份、升级与卸载

- **升级或迁移数据前**：先停止服务，再单独备份当前配置的 `rustdesk-console.main.data_dir`（默认 `/srv/rustdesk-console`）和 `/etc/rustdesk-console`，并在升级前核对备份归档内容。
- **升级方式**：OpenWrt 未启用内置的 systemd/Docker 更新器，请通过 OpenWrt 软件包升级。
- **卸载行为**：卸载软件包会停止 Console，但会保留当前 `data_dir`（默认 `/srv/rustdesk-console`）中的数据与 `/etc/rustdesk-console` 中的凭据，直到你手动删除。

**备份并升级：**

```sh
# 1. 停止服务，备份实际配置的数据目录与凭据，并核对归档内容
/etc/init.d/rustdesk-console stop
DATA_DIR="$(uci -q get rustdesk-console.main.data_dir || echo /srv/rustdesk-console)"
BACKUP="/root/rustdesk-console-backup-$(date +%Y%m%d).tar.gz"
tar -czf "$BACKUP" "$DATA_DIR" /etc/rustdesk-console
tar -tzf "$BACKUP" | head

# 2. 校验后安装新版本 APK 并重新启动
apk --allow-untrusted add ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk
/etc/init.d/rustdesk-console start
```

**卸载软件包（数据与凭据会保留，需按需手动清理）：**

```sh
apk del luci-app-rustdesk-console rustdesk-console
```

---

## 为什么自带独立 Node 运行时

经实测，`1.11.0` 的 ARM64 musl SEA 单文件包无法正常加载 `sqlite3` 和 `sharp`，而使用原版 Node 运行时两者都能稳定运行。

- **自带独立运行环境**：`npm run build:openwrt` 会将原版 Node 二进制、打包后的 JavaScript 入口和原生模块一起安装到 `/usr/lib/rustdesk-console`，不依赖系统里的 Node 软件包。

> [!IMPORTANT]
> SDK **仅在软件包文件内部**将 Alpine 的 `libc.musl-*.so.1` 依赖指向改为 OpenWrt 的 `libc.so`，绝不会替换路由器系统的 libc 文件。请务必在打包完成后直接测试最终生成的 APK，不要只检查输入构建目录。

---

## 使用 OpenWrt SDK 构建

1. **构建后端产物**：在目标架构对应的 Linux musl 环境（Node 24）中构建运行产物到 `dist-sea/`（与现有构建工具共用目录名；命令会自动检查生成的启动器能否正常完成原生模块加载、数据库迁移和 HTTP 健康检查）：

   ```sh
   npm ci && npm run build:openwrt
   ```

2. **获取前端产物**：从 [rustdesk-console-web](https://github.com/databk/rustdesk-console-web/releases) 下载并校验对应的 musl 发行包（已测试前端版本为 **1.7.0**），单独解压到指定目录：

   ```sh
   mkdir -p /absolute/path/web
   tar -xzf rustdesk-console-web-*.tar.gz -C /absolute/path/web
   ```

3. **准备 OpenWrt SDK**：下载并解压对应 OpenWrt 版本和架构的官方 SDK，将 `openwrt/rustdesk-console` 和 `openwrt/luci-app-rustdesk-console` 复制到 `package/` 目录，并安装 SDK 的 LuCI feed（使用全新 SDK 时必须执行）：

   ```sh
   cp -r openwrt/rustdesk-console openwrt/luci-app-rustdesk-console /path/to/sdk/package/
   cd /path/to/sdk
   ./scripts/feeds update luci && ./scripts/feeds install -a -p luci
   ```

4. **选择并编译两个软件包**：在 `menuconfig` 中将 `rustdesk-console`（位于 **Network**）与 `luci-app-rustdesk-console`（位于 **LuCI → 3. Applications**）均选为模块（`M`），再运行 `make defconfig` 并编译：

   ```sh
   make menuconfig
   make defconfig
   make package/rustdesk-console/compile V=s \
     CONSOLE_BUNDLE=/absolute/path/dist-sea WEB_BUNDLE=/absolute/path/web
   make package/luci-app-rustdesk-console/compile V=s \
     CONSOLE_BUNDLE=/absolute/path/dist-sea WEB_BUNDLE=/absolute/path/web
   ```

- **构建环境说明**：SDK 路径中不能包含空格。`Dockerfile.sdk` 提供了 Debian 构建环境；建议将 SDK 置于 Docker 卷中，并将 Windows 源码目录作为输入挂载。
- **自动打包检查**：包架构、`libc`/`libgcc`/`libstdcpp` 依赖名、配置文件清单及服务脚本均由 SDK 提供。打包前会自动校验产物元数据和 ELF 架构，后端版本必须与 `PKG_VERSION` 一致。

---

## 验证

- **运行时自检（`scripts/test-runtime.mjs`）**：测试最终运行时的 `sqlite3` 读写、`sharp` 缩放/PNG 解码、数据库迁移与 HTTP 健康检查接口。请在目标架构的用户态环境中传入构建产物路径运行。
- **`x86_64` 虚拟机实测记录（2026-11-11）**：在运行中的 OpenWrt `25.12.6` 虚拟机上完成了 `x86_64` APK 验证，覆盖 `procd` 启动、浏览器登录、服务重启后账号保留以及通过 LuCI 保存并应用来禁用/重新启用 Console；期间网络、DHCP、防火墙与 `uhttpd` 配置哈希未发生变化（该虚拟机未执行整机重启）。
- **ARM64 验证**：通过下方的隔离 QEMU 虚拟机完成；因缺少 ARM64 实体设备，其 LuCI 页面尚未在浏览器中单独操作测试。

> [!WARNING]
> 软件包目录中必须**有且仅有**一个版本的各 Console 软件包。切勿在日常使用的路由器上运行下方会执行卸载清理的容器测试。

<details>
<summary>临时容器安装测试（<code>test-package.sh</code> 与 <code>test-installed.mjs</code>）</summary>

在临时隔离环境中验证安装后的启动脚本和文件权限，以 `rustdesk-console` 专用账号运行前后端进程，检查 Web 代理和登录流程，重启服务并核对文件归属与数据保留。运行前需要设置 `OPENWRT_PACKAGE_TEST=1` 并由测试脚本准备环境快照。容器测试无法覆盖 `procd` 守护和整机重启，这两项需要在真实 OpenWrt 系统中单独验证。

```sh
docker build -f openwrt/Dockerfile.test -t console-openwrt-test openwrt
docker run --rm --network none --cpus 2 --memory 768m \
  -e OPENWRT_PACKAGE_TEST=1 \
  -v "$PWD:/repo:ro" -v "$PWD/build/openwrt-25.12.6-x86_64:/packages:ro" \
  console-openwrt-test sh /repo/openwrt/test-package.sh
```

</details>

<details>
<summary>完整 ARM64 QEMU 虚拟机测试（<code>test-qemu.py</code>）</summary>

使用 QEMU 的 `virt` 机型与 Cortex-A53 CPU 启动官方 OpenWrt ARM system-ready 镜像，在真实虚拟机内核中测试最终的 `aarch64_generic` APK：包括默认禁用安装、以服务用户通过 `procd` 启动、SQLite/`sharp`、前端 HTTP 与登录、服务重启、虚拟机整机重启、数据持久保存与卸载。脚本使用临时磁盘且不挂网络接口，并不模拟特定的 Rockchip 或 Qualcomm 路由器硬件板型。

先准备产物目录，放入从 [OpenWrt 25.12.6 armsr/armv8 release](https://downloads.openwrt.org/releases/25.12.6/targets/armsr/armv8/) 下载并校验的以下文件：

| 本地文件名 | 发行版文件名 | SHA-256 |
| :--- | :--- | :--- |
| `kernel.bin` | `openwrt-25.12.6-armsr-armv8-generic-kernel.bin` | `2b9ce48df5536e993ee691339057828488e4a31be9c2bb5d3f6120f1135fcbb0` |
| `rootfs.img.gz` | `openwrt-25.12.6-armsr-armv8-generic-ext4-rootfs.img.gz` | `3f25a4ee0537f0a4336833047d7933e884c29450eefb7ac758155cbd0f5278d3` |

在已启用 Docker ARM 模拟的环境上拉取 `libstdcpp6`、`luci-base` 及其依赖到 `$ARM_ARTIFACTS/deps`，然后运行 QEMU 测试套件：

```sh
mkdir -p "$ARM_ARTIFACTS/deps"
docker run --rm -v "$ARM_ARTIFACTS/deps:/deps" \
  openwrt/rootfs@sha256:22f13387da208c0fb4150c41f3ec12e34cc5994a0717a49e50aa9f9ae6cb5e7b \
  sh -ec 'apk update; apk fetch --recursive --output /deps libstdcpp6 luci-base'
docker build -f openwrt/Dockerfile.qemu -t console-openwrt-qemu openwrt
docker volume create console-openwrt-arm-test
docker run --rm --network none --cpus 2 --memory 2g \
  -v console-openwrt-arm-test:/work -v "$PWD:/repo:ro" \
  -v "$ARM_ARTIFACTS:/artifacts:ro" \
  -v "$PWD/build/openwrt-25.12.6-aarch64_generic:/packages:ro" \
  console-openwrt-qemu python3 -u /repo/openwrt/test-qemu.py \
    --artifacts /artifacts --packages /packages --work /work/run-1
```

- **运行提示**：请先将 `ARM_ARTIFACTS` 设为绝对路径。该 rootfs 镜像使用的是 OpenWrt 的 `aarch64_generic` 架构标签，**切勿**用 Docker 的 `--platform linux/arm64` 覆盖它。
- **工作目录与输出**：运行器拒绝覆盖非空工作目录，每次执行请换一个新的子目录。测试通过时输出会以 `ARM64_VM_PACKAGE_TEST_OK` 结尾，完整串口日志保存在工作卷中。该流程验证的是对应软件包的 ABI，并不涵盖所有 ARM64 开发板或独立的 `aarch64_cortex-a53` 包架构。

</details>

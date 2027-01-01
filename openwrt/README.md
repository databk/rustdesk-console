# Native OpenWrt Package

**English** · [简体中文](README.zh-CN.md)

[Home](../README.md) · [Operations Guide](../docs/guide.md)

These OpenWrt SDK package definitions bundle the RustDesk Console API, its private Node runtime, and the native web frontend. `luci-app-rustdesk-console` adds a **Services → RustDesk Console** settings page in LuCI.

The packages do **not** install `hbbs`/`hbbr` and never change your network, DHCP, DNS, firewall, or `uhttpd` settings. This work partially addresses [issue #287](https://github.com/databk/rustdesk-console/issues/287); automated stable release publishing and additional package targets remain planned work.

---

## Tested Targets and Resource Footprint

| Target | Format | Verification Scope |
| :--- | :--- | :--- |
| **OpenWrt 25.12.6 / `x86_64`** | APK | Real VM install, `procd`, browser login, service restart, LuCI save/apply |
| **OpenWrt 25.12.6 / `aarch64_generic`** | APK | Full QEMU VM, `procd`, HTTP login, service restart, full reboot, persistence |
| **Physical ARM64 / other ARM64 arches / 24.10** | APK / IPK | Untested |

- **Test environment**: Both test setups had `1 GiB` of RAM.
- **Disk & memory usage**: Installed files take about `184 MiB` of disk space, and the backend used roughly `170 MiB` RSS while idle.
- **Reference only**: These numbers are sample measurements, not a strict minimum memory requirement or load limit.

---

## Install and Configure

### 1. Pre-Install Checks and APK Installation

- **Verify unsigned APKs**: For locally built unsigned packages, verify each APK's SHA-256 checksum against the build output before using `--allow-untrusted`.
- **Preview before installing**: Run `--simulate` first to preview package changes before installing, and avoid running a full system upgrade alongside Console installation.
- **Match target architecture**: Check `/etc/apk/arch` and only install packages built with that target's SDK. An `aarch64_generic` APK does not work on `aarch64_cortex-a53` — never override the package manager's architecture checks.

On OpenWrt 25.12, with matching packages in the current directory and official dependency feeds available:

```sh
apk update
apk --allow-untrusted add --simulate ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk
apk --allow-untrusted add ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk
```

Installation creates a dedicated `rustdesk-console` system user and leaves UCI set to `enabled=0` by default so OpenWrt's standard post-install hook does not start the service automatically.

### 2. Enable on LAN and Complete Setup

By default, the web frontend binds to loopback until configured. Set `bind_addr` to your router's LAN IP, enable and start the service, and open `http://<router-ip>:21114/setup` promptly to create the first administrator account:

```sh
uci set rustdesk-console.main.bind_addr='192.168.1.1'
uci set rustdesk-console.main.enabled='1'
uci commit rustdesk-console
/etc/init.d/rustdesk-console start

# Verify service status and startup logs
/etc/init.d/rustdesk-console status
logread -e rustdesk-console
```

First startup automatically generates the JWT secret in `/etc/rustdesk-console/credentials` (root-only, mode `0600`).

> [!NOTE]
> Avoid exposing unencrypted port `21114` directly on WAN. Keep Console bound to your LAN interface or put an HTTPS reverse proxy in front of it.

### 3. Ports, Storage, and Runtime Limits

| Setting | Default / Behavior |
| :--- | :--- |
| **Web frontend port** | `21114` (configurable; binds to loopback until `bind_addr` is set; avoid port conflicts) |
| **Backend API** | `127.0.0.1:21120` (configurable; backend supports `HOST` explicitly; avoid port conflicts) |
| **Credentials** | `/etc/rustdesk-console/credentials` (generated on first start, root-only, mode `0600`) |
| **Data directory** | `/srv/rustdesk-console` (owned by `rustdesk-console`, stored persistently on rootfs rather than `/var -> /tmp`) |
| **External storage** | Configurable under `/mnt` or `/opt` — confirm the mount is active before enabling; never use temporary memory storage |
| **`procd` safeguards** | Caps JS heap at `128 MiB` (not a total RSS limit), lowers process priority, limits crash retries, and runs migrations before serving |
| **Pre-restart backup** | Copies the stopped SQLite database and journals to `pre-migration/` on each restart (a single pre-restart local backup copy, not a full backup history) |

### 4. Backup, Upgrades, and Uninstall

- **Before upgrading or moving data**: Stop the service first, then take a separate backup of your configured `rustdesk-console.main.data_dir` (default `/srv/rustdesk-console`) and `/etc/rustdesk-console`, and verify the archive contents before upgrading.
- **Upgrades**: The built-in systemd/Docker updater is disabled on OpenWrt; upgrade through OpenWrt packages instead.
- **Uninstall**: Removing the packages stops Console while leaving your configured `data_dir` (default `/srv/rustdesk-console`) and `/etc/rustdesk-console` intact until you remove them manually.

**Backup and upgrade:**

```sh
# 1. Stop the service, back up the configured data directory and credentials, and verify the archive
/etc/init.d/rustdesk-console stop
DATA_DIR="$(uci -q get rustdesk-console.main.data_dir || echo /srv/rustdesk-console)"
BACKUP="/root/rustdesk-console-backup-$(date +%Y%m%d).tar.gz"
tar -czf "$BACKUP" "$DATA_DIR" /etc/rustdesk-console
tar -tzf "$BACKUP" | head

# 2. Verify checksums, install the new APKs, and start the service
apk --allow-untrusted add ./rustdesk-console-*.apk ./luci-app-rustdesk-console-*.apk
/etc/init.d/rustdesk-console start
```

**Uninstall (keeps data and credentials until manually removed):**

```sh
apk del luci-app-rustdesk-console rustdesk-console
```

---

## Why a Private Runtime

The tested `1.11.0` ARM64 musl SEA binary failed to load `sqlite3` and `sharp`, whereas both worked reliably with the unmodified Node runtime.

- **Bundled private runtime**: `npm run build:openwrt` packages the original Node binary together with the bundled JavaScript entry point and native modules under `/usr/lib/rustdesk-console`, so no system Node package is required.

> [!IMPORTANT]
> The SDK rewrites Alpine's `libc.musl-*.so.1` dependencies to OpenWrt's `libc.so` **inside the packaged files only** — the router's system libc is never touched. Always test the final built APK after this step instead of relying only on checks of the input bundle.

---

## Build from the OpenWrt SDK

1. **Build the backend bundle**: In a Linux musl environment matching the target architecture (Node 24), build the runtime bundle into `dist-sea/` (shared with existing build tooling; the command also verifies native modules, database migrations, and the HTTP health check against the generated launcher):

   ```sh
   npm ci && npm run build:openwrt
   ```

2. **Fetch the frontend bundle**: Download and verify the matching musl release archive from [rustdesk-console-web](https://github.com/databk/rustdesk-console-web/releases) (tested frontend: **1.7.0**), then extract it into a dedicated directory:

   ```sh
   mkdir -p /absolute/path/web
   tar -xzf rustdesk-console-web-*.tar.gz -C /absolute/path/web
   ```

3. **Prepare the OpenWrt SDK**: Download and extract the official SDK for your target OpenWrt release and architecture, copy `openwrt/rustdesk-console` and `openwrt/luci-app-rustdesk-console` into `package/`, and install the SDK's LuCI feed (required when starting from a fresh SDK):

   ```sh
   cp -r openwrt/rustdesk-console openwrt/luci-app-rustdesk-console /path/to/sdk/package/
   cd /path/to/sdk
   ./scripts/feeds update luci && ./scripts/feeds install -a -p luci
   ```

4. **Select and compile both packages**: Open `menuconfig` to select `rustdesk-console` (under **Network**) and `luci-app-rustdesk-console` (under **LuCI → 3. Applications**) as modules (`M`), run `make defconfig`, and compile:

   ```sh
   make menuconfig
   make defconfig
   make package/rustdesk-console/compile V=s \
     CONSOLE_BUNDLE=/absolute/path/dist-sea WEB_BUNDLE=/absolute/path/web
   make package/luci-app-rustdesk-console/compile V=s \
     CONSOLE_BUNDLE=/absolute/path/dist-sea WEB_BUNDLE=/absolute/path/web
   ```

- **Build environment notes**: SDK paths must not contain spaces. `Dockerfile.sdk` provides a Debian build environment; keep the SDK in a Docker volume and mount Windows source directories as input.
- **Automated packaging checks**: The SDK supplies the package architecture, `libc`/`libgcc`/`libstdcpp` dependency names, conffiles, and service scripts. Bundle metadata and ELF architecture are checked before packaging, and the backend version must match `PKG_VERSION`.

---

## Validation

- **Runtime self-test (`scripts/test-runtime.mjs`)**: Checks the final runtime's `sqlite3` read/write, `sharp` resize/PNG decode, migrations, and HTTP health endpoint. Run it with the bundle path inside the matching target userland.
- **Live `x86_64` VM record (2026-11-11)**: Verified the `x86_64` APK on a running OpenWrt `25.12.6` VM — covering `procd` startup, browser login, service restart with account retention, and LuCI save/apply to disable and re-enable Console. Network, DHCP, firewall, and `uhttpd` config hashes stayed unchanged (that VM was not rebooted).
- **ARM64 validation**: Verified in the isolated QEMU VM below; no physical ARM64 router was available, and its LuCI page has not been separately tested in a browser.

> [!WARNING]
> The package directory must contain **exactly one** version of each Console package. Never run the destructive container install/uninstall test below on an active router.

<details>
<summary>Temporary container package test (<code>test-package.sh</code> &amp; <code>test-installed.mjs</code>)</summary>

Runs inside a temporary isolated environment to check the installed launcher and file permissions, start both processes as the `rustdesk-console` user, verify the web proxy and login flow, restart services, and confirm file ownership and data retention. Requires `OPENWRT_PACKAGE_TEST=1` and environment snapshots prepared by the test script. Container tests do not cover `procd` supervision or full reboots; test those separately on a real OpenWrt system.

```sh
docker build -f openwrt/Dockerfile.test -t console-openwrt-test openwrt
docker run --rm --network none --cpus 2 --memory 768m \
  -e OPENWRT_PACKAGE_TEST=1 \
  -v "$PWD:/repo:ro" -v "$PWD/build/openwrt-25.12.6-x86_64:/packages:ro" \
  console-openwrt-test sh /repo/openwrt/test-package.sh
```

</details>

<details>
<summary>Full ARM64 QEMU VM test (<code>test-qemu.py</code>)</summary>

Boots the official OpenWrt ARM system-ready image with QEMU's `virt` machine and Cortex-A53 CPU to test the final `aarch64_generic` APK inside a real guest kernel: disabled install, `procd` startup as the service user, SQLite/`sharp`, frontend HTTP and login, service restart, full VM reboot, persistence, and uninstall. Uses temporary disks with no network interface and does not emulate a specific Rockchip or Qualcomm router board.

Prepare an artifact directory containing these verified files from the [OpenWrt 25.12.6 armsr/armv8 release](https://downloads.openwrt.org/releases/25.12.6/targets/armsr/armv8/):

| Local Filename | Release Filename | SHA-256 |
| :--- | :--- | :--- |
| `kernel.bin` | `openwrt-25.12.6-armsr-armv8-generic-kernel.bin` | `2b9ce48df5536e993ee691339057828488e4a31be9c2bb5d3f6120f1135fcbb0` |
| `rootfs.img.gz` | `openwrt-25.12.6-armsr-armv8-generic-ext4-rootfs.img.gz` | `3f25a4ee0537f0a4336833047d7933e884c29450eefb7ac758155cbd0f5278d3` |

Download `libstdcpp6`, `luci-base`, and their dependencies into `$ARM_ARTIFACTS/deps` (with Docker ARM emulation enabled), then run the QEMU suite:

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

- **Run notes**: Set `ARM_ARTIFACTS` to an absolute path first. Do **not** override the rootfs image's OpenWrt `aarch64_generic` architecture label with Docker's `--platform linux/arm64`.
- **Work directory & output**: The runner refuses to overwrite a nonempty work directory; use a fresh run subdirectory each time. A passing run ends with `ARM64_VM_PACKAGE_TEST_OK`, and full serial logs stay saved in the work volume. This validates the tested package ABI, not all ARM64 boards or the separate `aarch64_cortex-a53` package architecture.

</details>

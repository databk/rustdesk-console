# 已删除设备与恢复

[English](device-tombstones.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](guide.zh-CN.md)

本文说明 Console 如何在删除设备后阻止其随后续心跳重新上线，如何联动 `hbbs` 拉黑设备并释放 ID，以及如何按需恢复已删除设备。

> [!NOTE]
> 在 Console 中删除设备时，除移除 `peers` 表中的记录外，还会在 `device_tombstones` 表中写入一条**已删除记录**。若无此记录，仍在运行的客户端下次发送心跳时会被服务端自动识别为新设备重新注册，导致已删除设备反复出现。

---

## 删除后的客户端行为

只要该已删除记录存在，设备就不会重新出现在设备列表中，直至管理员手动恢复。设备删除后，客户端进程可能仍在后台运行，此为正常现象，Console 将按以下规则处理：

- **心跳请求**：在已删除记录存在期间会被直接忽略。
- **系统信息（`sysinfo`）上报**：服务端返回 `ID_DELETED`，使原生 RustDesk 客户端停止重复重试上报。
- **开启克隆隔离时**：若启用了 [Windows 克隆客户端隔离](clone-isolation.zh-CN.md)，客户端必须在请求中携带 `id` 才会收到 `ID_DELETED`；未携带 `id` 的上报会在前置校验中被拒绝并返回 `ID_NOT_FOUND`，客户端将继续重试。

---

## 查看与恢复已删除设备（界面与接口）

### 管理后台

进入 **设备管理（Devices）**，点击工具栏中的 **已删除设备（Deleted devices）**（需具备全局 `devices.delete` 权限）。弹窗会列出所有已删除设备，每条记录均提供 **恢复（Restore）** 按钮。点击恢复后，系统会移除已删除记录、解除删除时在 `hbbs` 上设置的拉黑状态，设备下次发送心跳时将自动重新上线。

### API 接口

| 方法 | 路径 | 权限 | 用途 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/devices/tombstones` | `devices.delete`（全局） | 列出已删除设备 |
| `POST` | `/api/devices/tombstones/:uuid/restore` | `devices.delete`（全局） | 恢复单台已删除设备 |

> [!IMPORTANT]
> 已删除设备记录涵盖所有设备组，因此这两个接口都要求持有**全局** `devices.delete` 权限，只拥有单个设备组的删除权限无法调用。

将以下命令中的 `<server-ip>` 替换为 Console 地址，`<ADMIN_JWT_TOKEN>` 替换为管理员登录令牌：

```bash
# 1. 查询已删除设备列表，从返回结果中复制目标设备的 `uuid`
curl -s 'http://<server-ip>:21114/api/devices/tombstones' \
  -H 'Authorization: Bearer <ADMIN_JWT_TOKEN>'

# 2. 按 `uuid` 恢复该设备（如果 `uuid` 包含特殊字符，请先做 URL 编码）
curl -X POST 'http://<server-ip>:21114/api/devices/tombstones/<console-device-key>/restore' \
  -H 'Authorization: Bearer <ADMIN_JWT_TOKEN>'
```

---

## 表字段说明（`device_tombstones`）

| 字段 | 说明 |
| :--- | :--- |
| `uuid` | Console 设备标识（删除时 `peers.uuid` 的值），主键。开启克隆隔离时，这里保存的是由 UUID 和 RustDesk ID 组合生成的设备标识。 |
| `deviceId` | 删除时最后已知的 RustDesk ID，用于在 `hbbs` 上拉黑和释放这个 ID。 |
| `banned` | 在 `hbbs` 上拉黑该设备 ID 成功执行后为 `true`。它反映的是实际执行结果，而不是有没有发起请求。 |
| `releaseRequested` | 删除时要求从 `hbbs` 的设备注册列表中释放 ID（即 `releaseId` 未显式设为 `false`）时为 `true`。保留这个标记后，管理员明确选择不释放 ID 时，恢复流程也不会再去重试释放。 |
| `idReleased` | 该 ID 已经实际从 `hbbs` 的设备注册列表中释放后为 `true`。一旦为 `true`，恢复时绝不会重复释放——替换机器可能已经占用了这个空闲 ID，再释放一次会破坏新机器的绑定。 |
| `deletedBy` | 执行删除操作的管理员 GUID（旧版本产生的历史记录为空）。 |
| `createdAt` | 删除时间戳。 |

---

## 删除与恢复流程

### 删除时的默认步骤（`DELETE /api/devices/:uuid`）

调用删除接口会先写入已删除记录，再对两项联动操作依次尝试执行（失败不会阻断删除）：

1. **在 `hbbs` 上拉黑该设备 ID**（需具备 `servers.ban` 权限）：若拉黑失败，设备在 Console 中仍处于已删除状态，但客户端仍可继续向 RustDesk 服务端注册。
2. **从 `hbbs` 的设备注册列表释放 ID**：释放该设备 ID，以便替换设备重新使用自定义 ID（如主机名）。不过只要上述拉黑仍然生效，在设备恢复前该 ID 仍会被拦截。

两项操作的结果会随删除接口返回（`protocolEnforcement`、`idRelease`），并分别记录在 `banned` 与 `idReleased` 字段中。

### 恢复顺序

点击恢复后按以下顺序执行：

1. **解除 `hbbs` 拉黑**：当 `banned` 为 `true` 时，先在 `hbbs` 上取消拉黑。若解封失败，已删除记录将继续保留，防止丢失待解封 ID 的状态记录。
2. **按需重试释放 ID**：仅在 `releaseRequested` 为 `true` 且 `idReleased` 为 `false` 时，重新执行一次 ID 释放。
3. **移除已删除记录**：删除 `device_tombstones` 中的对应行，设备下次发送心跳时将自动重新上线。

---

## 删除后的“在线状态不一致”提示

设备列表会比对 `hbbs` 的设备注册列表与 Console 收到的心跳记录。一台已删除但仍在运行的设备，可能会被提示为“在 `hbbs` 在线但不在 Console 设备清单中”。

- 当仅存在于 `hbbs` 的条目命中已删除记录时，告警信息会附加 `mismatches.hbbs_only.tombstoned`，并标出已记录拉黑的设备 ID（`banned_device_ids`）。
- **若希望该设备重新接入**：前往 **设备管理 → 已删除设备** 执行恢复。
- **若确认保持删除**：检查 `hbbs` 上的拉黑是否已生效，并确认该客户端是否仍指向当前 Console。

---

## 手动清理数据库（应急方式）

> [!WARNING]
> **仅在 API 和网页后台都无法访问时**才直接操作数据库。手动删表记录会跳过解除 `hbbs` 拉黑的步骤，平时请优先通过 **恢复（Restore）** 按钮操作。

<details>
<summary>手动 SQL 清理步骤与注意事项</summary>

1. **操作前先备份数据库**：

   **SQLite（Docker Compose 部署）**：

   ```bash
   docker compose stop rustdesk-console && cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)"
   ```

   **MySQL / MariaDB**：

   ```bash
   mysqldump -h 127.0.0.1 -u rustdesk_console -p --single-transaction rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
   ```

2. **查询准确的 Console 设备标识（`uuid`）**，并确认其在 `hbbs` 上是否处于拉黑状态：

   **SQLite**：

   ```bash
   sqlite3 ./data/rustdesk-console.db \
     "SELECT uuid, deviceId, banned FROM device_tombstones;"
   ```

   **MySQL / MariaDB**：

   ```bash
   mysql -h 127.0.0.1 -u rustdesk_console -p rustdesk_console \
     -e "SELECT uuid, deviceId, banned FROM device_tombstones;"
   ```

3. **仅按 `uuid` 删除目标记录**；若先前停止了 SQLite 容器，删除完成后重新启动：

   **SQLite（Docker Compose 部署）**：

   ```bash
   sqlite3 ./data/rustdesk-console.db \
     "DELETE FROM device_tombstones WHERE uuid = '<console-device-key>';"
   docker compose start rustdesk-console
   ```

   **MySQL / MariaDB**：

   ```bash
   mysql -h 127.0.0.1 -u rustdesk_console -p rustdesk_console \
     -e "DELETE FROM device_tombstones WHERE uuid = '<console-device-key>';"
   ```

- **注意转义或参数化**：设备标识来源于客户端心跳，可能包含引号字符。执行 SQL 前请按数据库规则做好转义，或使用参数化查询。
- **务必按 `uuid` 而非 `deviceId` 删除**：`deviceId` 并不唯一——替换机器可能复用已释放的 ID，导致多条已删除记录共用同一 `deviceId`。按 `uuid` 删除方可确保仅删除选中的目标设备，与恢复接口的行为保持一致。
- **若 `banned` 为 `1`（`true`），请另行解除 `hbbs` 拉黑**：直接删除表记录不会通知 `hbbs`，需手动在 `hbbs` 中解除该 `deviceId` 的拉黑状态。

</details>

# Windows 克隆客户端隔离

[English](clone-isolation.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](guide.zh-CN.md)

用同一份系统镜像批量装机后，多台 Windows 机器往往会上报相同的 UUID（比如共享同一个 `MachineGuid`），但各自的 RustDesk 数字 ID 不同。开启本功能后，Console 可以在管理后台中把这些克隆机区分开来，互不覆盖。

> [!NOTE]
> **设备克隆隔离**默认关闭，可在管理后台（**设置 → 常规设置 → 设备克隆隔离** / Settings → General → Device Clone Isolation）或通过 `PUT /api/settings/general` 开启。无需配置环境变量、执行数据库迁移、修改客户端注册表，亦无需重新打包客户端。

---

## 工作原理

开启后，Console 会改变内部识别设备的方式，而每台客户端的 RustDesk 数字连接 ID 保持不变：

| 项目 | 默认模式 | 开启克隆隔离 |
| :--- | :--- | :--- |
| **设备内部标识** | 仅使用客户端上报的 UUID | 由上报的 UUID **和** RustDesk ID 组合生成的设备标识 |
| **已有设备记录** | 仅按 UUID 匹配 | 只有 UUID 和 RustDesk ID **同时匹配**时才会复用 |
| **RustDesk 数字 ID** | 保持不变 | 保持不变 |
| **生效范围** | 心跳与基础设备状态 | 心跳、系统信息、预设配置、账号绑定、审计记录、策略以及连接/断开队列全部统一使用该标识 |

### 多实例自动同步配置

服务启动时会从数据库读取此项配置至内存，更新配置时立即刷新，常规运行期间每 **60 秒** 自动拉取一次。共享同一数据库的多实例部署无需逐个重启，配置会自动同步。

> [!IMPORTANT]
> 尚未完成刷新的实例，最多仍会在 **60 秒** 内继续按旧的 UUID 方式匹配设备。此项配置较少变更，建议在无新设备上线的维护窗口内开启，待所有实例完成自动同步后再接收新的设备上报。

---

## 开启与验证

1. **先备份 Console 数据库**，再修改配置：

   **SQLite（Docker Compose 部署）**——先停止后端容器，完整复制 `./data` 目录（含 `rustdesk-console.db` 以及 `-wal`/`-shm` 文件），再重新启动：

   ```bash
   docker compose stop rustdesk-console && cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)" && docker compose start rustdesk-console
   ```

   *（非 Docker 的 SQLite 部署，请先停止 Console 进程，完整复制 `DATA_DIR` 目录后再启动。）*

   **MySQL / MariaDB**：

   ```bash
   mysqldump -h 127.0.0.1 -u rustdesk_console -p --single-transaction rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
   ```

2. **开启开关**：使用管理员账号登录管理后台，进入 **设置 → 常规设置**，开启 **设备克隆隔离** 并保存；或直接调用 `PUT /api/settings/general`（将 `<server-ip>` 替换为 Console 地址，`<ADMIN_JWT_TOKEN>` 替换为管理员登录令牌）：

   ```bash
   curl -X PUT 'http://<server-ip>:21114/api/settings/general' \
     -H 'Authorization: Bearer <ADMIN_JWT_TOKEN>' \
     -H 'Content-Type: application/json' \
     -d '{"watermarkEnabled": true, "deviceCloneIsolation": true}'
   ```

   - `watermarkEnabled` 为**必填项**：请传入当前水印开关值，避免意外将其重置（不确定时可先请求 `GET /api/settings/general` 查看当前配置）。
   - `deviceCloneIsolation` 在更新请求中为可选字段，修改此项设置时必须传入。
3. **验证两台克隆机独立识别**：使克隆机 A 与克隆机 B 上线，等待两台设备的心跳与系统信息上报。连续观察数个心跳周期，确认两个 ID 始终保持独立，再将两台设备加入同一地址簿。
4. **检查日常操作**：逐项确认独立别名、设备组与策略分配、在线状态、登录/退出及远程连接均正常。建议先使用数据库副本进行测试，再在生产环境开启。

> [!WARNING]
> **已有记录与地址簿归属**：原有地址簿条目将继续关联至旧 `peer` 记录当前保存的 ID。若开启隔离前多台克隆机已互相覆盖过此记录，请先核对实际 ID，再决定是否沿用其中的别名、已保存密码、归属人或策略。Console 无法还原被覆盖的历史，亦无法区分旧别名或密码最初属于哪台克隆机；新生成的克隆机记录不会自动继承旧设置。

---

## 使用限制与回滚

- **生效范围边界**：此功能仅在 Console 内部生效，不改变 `hbbs` 对 UUID 的处理，不修改 Windows `MachineGuid`，亦无法区分**同时**上报相同 UUID 与相同 RustDesk ID 的两台机器。`hbbs` 侧的路由需单独测试。
- **修改数字 ID 的影响**：开启隔离后，修改客户端的 RustDesk 数字 ID 会在 Console 中生成一台新设备。旧设备原有的地址簿与策略仍保留在旧记录上，需手动重新分配。
- **必须同时携带 ID 与 UUID**：开启隔离后，系统信息上报与账号绑定均要求同时携带 ID 与 UUID。未携带 ID 的系统信息上报会被拒绝并返回 `ID_NOT_FOUND`；未携带 ID 的绑定或解绑请求将被跳过，避免误改其他克隆机。
- **历史数据与审计记录**：开启后不会自动清理旧记录。既有审计历史保持不变，新产生的审计记录将使用组合后的设备标识。
- **建议进行真机验证**：仓库中的自动化测试基于模拟客户端上报与真实 SQLite 数据库运行，不能替代使用实际 RustDesk 1.5.0 客户端与 `hbbs` 环境的真机测试。

> [!CAUTION]
> **请勿随意关闭此开关**：关闭后，默认模式无法识别组合生成的设备标识，可能导致设备重复出现或被错误合并。如需回滚，请先停止 Console，恢复开启前的数据库备份，再启动原版本——备份之后的数据变更将会丢失。

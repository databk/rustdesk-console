# Windows Cloned Client Isolation

**English** · [简体中文](clone-isolation.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

Keeps cloned Windows machines separate inside Console when they report the same UUID (for example, systems imaged with the same `MachineGuid`) while using different RustDesk numeric IDs.

> [!NOTE]
> **Device Clone Isolation** is **off** by default. You can toggle it in the admin UI (**Settings → General → Device Clone Isolation**) or via `PUT /api/settings/general`. No environment variables, database migrations, Windows registry edits, or custom client builds are needed.

---

## How It Works

When enabled, Console changes how it identifies devices internally without touching any client's RustDesk numeric connection ID:

| Aspect | Default Mode | Clone Isolation Enabled |
| :--- | :--- | :--- |
| **Internal device key** | Reported client UUID only | Combined key built from reported UUID **and** RustDesk ID |
| **Existing records** | Matched by UUID | Reused only when **both** UUID and RustDesk ID match |
| **Numeric connection ID** | Unchanged | Unchanged |
| **Where the key is used** | Heartbeats & basic device state | Heartbeats, system info, presets, account binding, audit records, strategies, and connection/disconnect queues |

### Multi-Instance Config Sync

Console loads this setting from the database into memory on startup, refreshes it immediately on updates, and re-checks it every **60 seconds**. Multi-instance deployments sharing one database sync automatically without restarting each instance.

> [!IMPORTANT]
> An instance that has not refreshed yet will keep matching devices by UUID only for up to **60 seconds**. Because this setting is rarely changed, it is best enabled during a quiet maintenance window when no new device heartbeats are coming in, so every instance picks up the updated setting before accepting new device writes.

---

## Enable and Verify

1. **Back up the Console database** before changing this setting:

   **SQLite (Docker Compose)** — stop Console, copy `./data` (including `rustdesk-console.db` and any `-wal`/`-shm` files), then start it again:

   ```bash
   docker compose stop rustdesk-console && cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)" && docker compose start rustdesk-console
   ```

   *(For non-Docker SQLite deployments, stop the Console process and copy your `DATA_DIR` directory before restarting.)*

   **MySQL / MariaDB**:

   ```bash
   mysqldump -h 127.0.0.1 -u rustdesk_console -p --single-transaction rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
   ```

2. **Enable the setting** as an administrator under **Settings → General → Device Clone Isolation** and save, or call `PUT /api/settings/general` directly (replace `<server-ip>` with your Console host and `<ADMIN_JWT_TOKEN>` with an admin JWT token):

   ```bash
   curl -X PUT 'http://<server-ip>:21114/api/settings/general' \
     -H 'Authorization: Bearer <ADMIN_JWT_TOKEN>' \
     -H 'Content-Type: application/json' \
     -d '{"watermarkEnabled": true, "deviceCloneIsolation": true}'
   ```

   - `watermarkEnabled` is **required** — pass your current watermark setting so the request does not reset it (you can check the current value with `GET /api/settings/general`).
   - `deviceCloneIsolation` is optional in update requests, so include it whenever you want to change it.
3. **Bring clone A and clone B online** and allow their heartbeats and system info to report. Observe them across several heartbeat intervals to confirm both IDs remain separate, then add both devices to the same address book.
4. **Verify everyday workflows**: check independent aliases, group and strategy assignments, online status, login/logout, and remote connections. Test on a copy of your database before enabling this in production.

> [!WARNING]
> **Existing records & address books**: An existing address-book entry stays tied to whichever RustDesk ID is currently stored on its legacy `peer` row. If clones overwrote that row before you enabled isolation, verify the ID before trusting its alias, saved password, owner, or strategy. Console cannot recover overwritten history or tell which clone originally owned an old alias or password, and new clone records intentionally do not copy those old settings.

---

## Limits and Rollback

- **Server & client scope**: This setting only affects Console. It does not change how `hbbs` handles UUIDs, does not modify Windows `MachineGuid`, and cannot separate clones that report **both** the same UUID and the same RustDesk ID. Test `hbbs` routing separately.
- **Changing a numeric ID**: With isolation enabled, changing a client's RustDesk numeric ID creates a new device in Console. The old device keeps its address books and strategy, so you will need to reassign them manually.
- **Both ID and UUID are required**: System-info uploads and account binding require **both** ID and UUID in this mode. A sysinfo upload without an ID is rejected with `ID_NOT_FOUND`; binding or unbinding without an ID is skipped so Console does not modify the wrong clone.
- **Existing records & audit history**: Legacy rows are not cleaned up automatically. Past audit records stay as-is, while new audit records use the combined key.
- **Test on real clients**: Automated tests in this repository run against simulated client reports and a real SQLite database; they do not replace testing with your actual RustDesk 1.5.0 clients and `hbbs` deployment.

> [!CAUTION]
> **Do not disable this setting after enabling it**: The default mode cannot recognize combined keys and may create duplicate devices or merge unrelated ones. To roll back, stop Console, restore the database backup taken before enabling isolation, and start the original image — any changes made after that backup will be lost.

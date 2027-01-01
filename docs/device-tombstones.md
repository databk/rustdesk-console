# Deleted Devices & Restore

**English** · [简体中文](device-tombstones.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

Explains how Console prevents deleted devices from re-registering on subsequent heartbeats, coordinates `hbbs` bans and ID release, and restores deleted devices on demand.

> [!NOTE]
> Deleting a device in Console removes its `peers` row **and** writes a **deleted-device record** to `device_tombstones`. Without that record, any client still running in the background would be added back on its next heartbeat, because the heartbeat handler registers unknown devices automatically.

---

## What Happens After Deletion

The deleted-device record keeps a device out of your device list until an administrator restores it. Clients that stay running after being deleted are normal and handled cleanly:

- **Heartbeats**: Ignored while the deleted-device record exists.
- **System-info (`sysinfo`) uploads**: Answered with `ID_DELETED` so native RustDesk clients stop retrying in bursts.
- **Interaction with clone isolation**: When [Windows Cloned Client Isolation](clone-isolation.md) is enabled, the client must include `id` to receive `ID_DELETED`. Uploads missing `id` are rejected earlier with `ID_NOT_FOUND`, so those clients will keep retrying.

---

## Managing Deleted Devices (UI & API)

### Admin UI

Open **Devices** and click **Deleted devices** in the toolbar (requires global `devices.delete` permission). The dialog lists all deleted devices with a **Restore** button next to each one. Clicking **Restore** removes the deleted-device record, unbans the device ID on `hbbs` if it was banned during deletion, and allows the device to register again on its next heartbeat.

### API Endpoints

| Method | Path | Permission | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/devices/tombstones` | `devices.delete` (global) | List deleted devices |
| `POST` | `/api/devices/tombstones/:uuid/restore` | `devices.delete` (global) | Restore one deleted device |

> [!IMPORTANT]
> Deleted-device records cover all device groups, so both endpoints require a **global** `devices.delete` permission rather than a single-group grant.

Replace `<server-ip>` with your Console host and `<ADMIN_JWT_TOKEN>` with an administrator JWT token:

```bash
# 1. List deleted devices and copy the target `uuid` from the response
curl -s 'http://<server-ip>:21114/api/devices/tombstones' \
  -H 'Authorization: Bearer <ADMIN_JWT_TOKEN>'

# 2. Restore that device by its `uuid` (URL-encode if it contains special characters)
curl -X POST 'http://<server-ip>:21114/api/devices/tombstones/<console-device-key>/restore' \
  -H 'Authorization: Bearer <ADMIN_JWT_TOKEN>'
```

---

## Record Fields (`device_tombstones`)

| Column | Description |
| :--- | :--- |
| `uuid` | Console device key (`peers.uuid` at deletion time); primary key. With clone isolation enabled, this is the combined key built from UUID and RustDesk ID. |
| `deviceId` | Last known RustDesk ID at deletion time. Used to ban and release the ID on `hbbs`. |
| `banned` | `true` when the device ID was actually banned on `hbbs`. Records a completed result, not just an attempt. |
| `releaseRequested` | `true` when the caller asked to free the ID from the `hbbs` peer registry (`releaseId` was not `false`). Keeping this choice ensures restore only retries releasing the ID when the operator wanted it released. |
| `idReleased` | `true` when the ID has actually been freed from the `hbbs` peer registry. Restore never releases the ID again once this is `true`: a replacement machine may already have claimed the freed ID, and releasing it again would break that machine's binding. |
| `deletedBy` | User GUID of the admin who deleted the device (empty for legacy rows). |
| `createdAt` | Timestamp when the device was deleted. |

---

## Delete & Restore Steps

### Delete Defaults (`DELETE /api/devices/:uuid`)

Deleting a device saves the deleted-device record first, then runs two follow-up actions that are attempted in order; failures do not block deletion:

1. **Ban on `hbbs`**: Bans the device ID on `hbbs` (requires `servers.ban`). If the ban fails, the device still stays deleted in Console, though it can continue registering with the RustDesk server.
2. **Release ID from `hbbs`**: Frees the device ID from the `hbbs` peer registry so a replacement machine can reuse a custom ID (such as a hostname). While the default ban is active, the ID remains blocked until the device is restored.

The results of both actions are returned in the delete response (`protocolEnforcement`, `idRelease`) and saved in `banned` and `idReleased`.

### Restore Order

Restoring a deleted device runs three steps in order:

1. **Unban on `hbbs`**: Runs when `banned` is `true`. If lifting the ban fails, the deleted-device record is kept so Console does not lose track of which ID still needs to be unbanned.
2. **Retry ID release (only if needed)**: Runs only when `releaseRequested` is `true` and `idReleased` is `false`.
3. **Remove the deleted-device record**: Deletes the row from `device_tombstones` so the next heartbeat registers the device again.

---

## "Inconsistent Presence" Warnings After Deletion

The device list compares the `hbbs` peer registry against Console's heartbeat inventory. A deleted machine that is still running may show up as *"online at hbbs but missing from the Console inventory"*.

- When an `hbbs`-only entry matches a deleted-device record, the warning also reports `mismatches.hbbs_only.tombstoned`, including whether the device ID was recorded as banned (`banned_device_ids`).
- **If the device should re-register**: Restore it under **Devices → Deleted devices**.
- **If it should remain removed**: Verify that the `hbbs` ban took effect and that the client still points to this Console.

---

## Manual Database Cleanup (Last Resort)

> [!WARNING]
> Run direct SQL **only** when both the API and Web UI are unavailable. Deleting a row manually skips lifting the ban on `hbbs` — always use **Restore** whenever possible so the server ban is cleared cleanly.

<details>
<summary>Manual SQL cleanup steps &amp; safety notes</summary>

1. **Back up the database first**:

   **SQLite (Docker Compose)**:

   ```bash
   docker compose stop rustdesk-console && cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)"
   ```

   **MySQL / MariaDB**:

   ```bash
   mysqldump -h 127.0.0.1 -u rustdesk_console -p --single-transaction rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
   ```

2. **Look up the exact Console device key (`uuid`)** and check whether the device was banned on `hbbs`:

   **SQLite**:

   ```bash
   sqlite3 ./data/rustdesk-console.db \
     "SELECT uuid, deviceId, banned FROM device_tombstones;"
   ```

   **MySQL / MariaDB**:

   ```bash
   mysql -h 127.0.0.1 -u rustdesk_console -p rustdesk_console \
     -e "SELECT uuid, deviceId, banned FROM device_tombstones;"
   ```

3. **Delete only the target row by `uuid`**, then start Console again if you stopped it:

   **SQLite (Docker Compose)**:

   ```bash
   sqlite3 ./data/rustdesk-console.db \
     "DELETE FROM device_tombstones WHERE uuid = '<console-device-key>';"
   docker compose start rustdesk-console
   ```

   **MySQL / MariaDB**:

   ```bash
   mysql -h 127.0.0.1 -u rustdesk_console -p rustdesk_console \
     -e "DELETE FROM device_tombstones WHERE uuid = '<console-device-key>';"
   ```

- **Escape quotes properly**: Device keys come from client heartbeats and can contain quote characters. Always escape the value for your database engine or pass it as a bound query parameter.
- **Always filter by `uuid`, not `deviceId`**: `deviceId` is not unique — replacement machines can reuse a freed ID, leaving multiple deleted-device records with the same `deviceId`. Filtering by `uuid` removes only the specific device you intended, matching the restore endpoint.
- **Unban separately on `hbbs` if `banned` was `1` (`true`)**: Direct SQL deletion does not contact `hbbs`, so you must lift the device ban on `hbbs` separately.

</details>

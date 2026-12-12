# Deleted devices (tombstones)

Deleting a device in Console does not only remove its `peers` row. Console
also writes a **tombstone** to the `device_tombstones` table. Without it the
next heartbeat would immediately recreate the device, because the heartbeat
handler registers unknown devices on sight.

A tombstone keeps the device deleted until an administrator restores it.
Clients that keep running after deletion are expected; their heartbeats are
ignored. Their sysinfo uploads are answered with `ID_DELETED` so the native
client stops re-uploading in bursts. With clone isolation enabled this needs
the client to send `id`; an upload without `id` is rejected earlier as
`ID_NOT_FOUND`, so that client keeps retrying.

## Where to manage deleted devices

Open **Devices** and use **Deleted devices** in the toolbar (the action is
gated by the global `devices.delete` permission). The dialog lists every
tombstone and offers a **Restore** action per device. Restoring removes the
tombstone, lifts the hbbs protocol ban recorded at deletion time, and lets the
next heartbeat register the device again.

The same operations are available through the API:

| Method | Path | Permission | Purpose |
|---|---|---|---|
| `GET` | `/api/devices/tombstones` | `devices.delete` (global) | List deleted devices |
| `POST` | `/api/devices/tombstones/:uuid/restore` | `devices.delete` (global) | Restore one deleted device |

Tombstones span every device group, so both endpoints require a **global**
`devices.delete` scope, not a group-scoped grant.

## Tombstone fields

| Column | Description |
|---|---|
| `uuid` | Console device key (`peers.uuid` at deletion time). Primary key. With clone isolation enabled this is the derived `(UUID, RustDesk ID)` key. |
| `deviceId` | Last known RustDesk ID at deletion time. Used to ban and release the ID at hbbs. |
| `banned` | `true` when the hbbs protocol ban was successfully applied. It records an achieved side effect, not a request. |
| `releaseRequested` | `true` when the operator asked for the ID to be freed from the hbbs peer registry (`releaseId` was not `false`). An explicit opt-out must survive the deletion, so restore only retries the release when this is `true`. |
| `idReleased` | `true` when the ID was actually freed from the hbbs peer registry. Restore does not release again once this is `true`: a replacement machine may already have claimed the freed ID, and releasing again would destroy its binding. |
| `deletedBy` | User GUID of the actor that deleted the device (empty for legacy rows). |
| `createdAt` | Deletion timestamp. |

## Delete defaults

`DELETE /api/devices/:uuid` writes the tombstone and then:

1. Bans the device ID at the hbbs admission layer (`servers.ban` permission
   required). A failed ban leaves the device deleted but lets it keep
   registering with the servers.
2. Releases the device ID from the hbbs peer registry so a replacement machine
   can claim a custom ID such as a hostname again. With the default ban the ID
   stays blocked until the device is restored.

Both follow-ups are best-effort. Their outcome is reported in the delete
response (`protocolEnforcement`, `idRelease`) and recorded in
`banned` / `idReleased`.

## Restore behavior

A restore:

1. Lifts the protocol ban when `banned` is `true`. If the ban cannot be lifted
   the tombstone is kept, because it is the only record of which ID to unban.
2. Retries the ID release only when `releaseRequested` is `true` and
   `idReleased` is `false`.
3. Deletes the tombstone. The next heartbeat registers the device again.

## “Inconsistent presence” after deletion

The device list compares the hbbs peer registry with the Console heartbeat
inventory. A deleted machine that still runs may appear as
"online at hbbs but missing from the Console inventory". When the hbbs-only
entry matches a tombstone, the warning additionally reports
`mismatches.hbbs_only.tombstoned`, including whether the protocol ban was
recorded (`banned_device_ids`). Restore the device from **Deleted devices** if
it should come back; otherwise verify that the ban was applied and that the
client points at this Console.

## Manual fallback

Only use direct database access when the API and UI are unavailable. Back up
the database first, then delete the row by its Console device key (`uuid`):

```sql
DELETE FROM device_tombstones WHERE uuid = '<console-device-key>';
```

Device keys come from device-supplied heartbeats and can contain quote
characters. Escape the key for your database engine, or bind it as a
parameter, before you run this statement.

`deviceId` is not unique: replacement machines can reuse a freed ID, and
multiple tombstones may then share it. Deleting by `uuid` removes only the
selected device's tombstone, matching what the restore endpoint does.

This bypasses the protocol ban cleanup; prefer **Restore** so the hbbs ban is
lifted as well.

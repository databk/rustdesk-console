# Web Client Permissions, P2P & Audit

**English** · [简体中文](web-client-integration.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

Browser remote control checks user permissions in Console, issues a short-lived authorization, and forwards traffic to your existing `hbbs`/`hbbr` servers through Console's built-in WebSocket gateway. The gateway only checks permissions and forwards the connection—remote passwords, screen video, chat, and file transfers stay encrypted end-to-end between the browser and the remote device, with no custom RustDesk server fork needed.

---

## Quick Setup (3 Steps)

1. **Configure and test in Settings → Web Client**: Sign in as a super administrator, enter your `hbbs` URL (e.g. `ws://hbbs:21118`), `hbbr` URL (e.g. `ws://hbbr:21119`), server public key (`cat ./data/server/id_ed25519.pub`), and allowed origin (e.g. `https://console.example.com`). Click **Test connectivity** to confirm `hbbs`, `hbbr`, and `/api/web-client/socket` all pass, then turn on **Enable** and save. *(If you sit behind an outer HTTPS reverse proxy, copy the Nginx example from [Web Client Gateway Deployment](../deploy/web-client-gateway/README.md).)*
2. **Grant role permissions**: Open **Roles**, enable `web_client.connect` (plus `web_client.file_transfer` and/or `web_client.view_camera` in the same role if needed), pick **Global** or **Device Group** scope, and assign the role to users. *(The system owner already has full access.)*
3. **Connect from the Devices page**: Open **Devices**, click **Web Connect** on an online `ACTIVE` device, and complete the remote device's native password or user approval prompt.

---

## Configuration

This feature is off by default. Super administrators configure it under **Settings → Web Client**. Settings are saved in Console's database and take effect immediately without a restart.

| Setting | Description |
| :--- | :--- |
| **Enable toggle** | When turned on, all other required fields must be filled in and valid |
| **ID server URL** | `ws://` or `wss://` address Console's backend uses to reach `hbbs` (e.g. `ws://hbbs:21118`) |
| **Relay server URL** | `ws://` or `wss://` address Console's backend uses to reach `hbbr` (e.g. `ws://hbbr:21119`) |
| **Server public key** | Base64 public key from `hbbs`/`hbbr` (`id_ed25519.pub`; leading and trailing spaces are trimmed automatically) |
| **Allowed origins** *(optional)* | Browser origins allowed to use the gateway, separated by newlines or commas; defaults to **Settings → General Settings → Site Frontend URL** when blank |
| **WebRTC P2P acceleration** *(off by default)* | Optional direct browser-to-device connection. When enabled, desktop sessions to RustDesk `1.5.0+` devices try P2P first and fall back to Console relay if direct connection fails. Needs an `hbbs` build with full WebRTC SDP and Trickle ICE forwarding (such as a `databk/rustdesk-server` release with the complete Trickle ICE forwarding fix; `hbbr` needs no changes). File transfer channels and camera sessions always use Console relay |
| **Custom ICE servers** *(optional)* | Site-wide STUN/TURN list (`stun:host[:port]` or `turn:host[:port][?transport=udp\|tcp] username credential`), stored as sensitive config and sent only to authorized browsers when WebRTC is enabled |

#### Custom ICE Servers Format Example

When **WebRTC P2P acceleration** is enabled, leave **Custom ICE servers** blank to use the browser's default public STUN servers, or enter one server per line (up to 16 entries):

```text
stun:stun.l.google.com:19302
turn:turn.example.com:3478?transport=udp turnuser turnpass
turns:turn.example.com:5349?transport=tcp turnuser turnpass
```

- `stun:` takes a single `stun:host[:port]` value with no credentials (`stuns:` is not accepted).
- `turn:` and `turns:` require three space-separated values (`url username credential`).

### Origins, Backend Addresses & Connectivity Test

- **Allowed origins**: Accepts `https://` origins and browser Secure Context loopback addresses (`http://localhost`, `http://*.localhost`, `http://127.0.0.1`, `http://[::1]`), automatically stripping trailing slashes. You can list multiple origins to support both LAN and public URLs; Console never guesses allowed origins from request `Host` or proxy headers.
- **Hidden backend addresses**: The ID and relay server URLs are used only by the Console backend and are never returned to regular browser users via `GET /api/web-client/config`. Browsers connect only to the same-origin `/api/web-client/socket` path, so you do not need public `wss://` `/ws/id` or `/ws/relay` endpoints. Older separate `idUpstreamUrl` / `relayUpstreamUrl` fields are merged automatically when read. Neither request bodies nor relay addresses sent by peers can override the gateway's backend servers.
- **Live connectivity test (`POST /api/settings/web-client/probe`)**: Super administrators can test draft or saved settings before enabling the Web Client. The backend measures WebSocket handshake latency to `hbbs` and `hbbr` in parallel and, if at least one valid allowed origin is configured, issues a 15-second one-time probe ticket so the browser can verify WebSocket Upgrade forwarding through your reverse proxy to `/api/web-client/socket`. Probe tickets cannot reach `hbbs` or `hbbr`.

  You can also run the probe from the command line with an administrator JWT (send `{}` to test currently saved settings, or pass draft fields to test before saving):

  ```bash
  curl -fsS -X POST https://console.example.com/api/settings/web-client/probe \
    -H "Authorization: Bearer <admin-jwt>" \
    -H "Content-Type: application/json" \
    -d '{
      "idServerUrl": "ws://hbbs:21118",
      "relayServerUrl": "ws://hbbr:21119",
      "serverPublicKey": "<contents-of-id_ed25519.pub>",
      "allowedOrigin": "https://console.example.com"
    }'
  ```

  Confirm that `origin.status`, `publicKey.status`, `idServer.status`, and `relayServer.status` all return `"ok"`. Note that this CLI probe verifies backend-to-`hbbs`/`hbbr` handshakes and issues a 15-second probe ticket only; to also verify browser WebSocket Upgrade forwarding through your outer reverse proxy (`/api/web-client/socket`), click **Test connectivity** in the Web UI (or connect a WebSocket client using the returned ticket).
- **Reverse proxy setup**: Any outer reverse proxy must forward WebSocket Upgrades on `/api/web-client/socket` to Console, preserve the original `Origin` header, and allow long-lived connections. Both the Console Web Docker Nginx image and **v1.8.1+** native frontend binaries already handle WebSocket Upgrade forwarding (older native frontend binaries before `v1.8.1` need an outer reverse proxy to route `/api/web-client/socket` directly to the Console backend). Native TCP/UDP ports and server keys stay unchanged. If you want to restrict direct browser access to `hbbs`/`hbbr` outside Console, close direct browser access to public `/ws/id`, `/ws/relay`, and `hbbs`/`hbbr` WebSocket ports `21118`/`21119`—see [Web Client Gateway Deployment](../deploy/web-client-gateway/README.md). Filling in the settings form does not replace configuring WebSocket forwarding on your outer reverse proxy.

> [!IMPORTANT]
> **Single-instance in-memory sessions**: Active grants and one-time connection tickets live in the Console process's memory. This setup is built for a single Console instance; restarting Console closes active web sessions. If you run multiple instances, each user's authorization HTTP request and follow-up WebSocket connection must land on the same instance—random load balancing without sticky sessions is not supported.

---

## Roles & Device Access

Aside from the system owner, every user must be granted `web_client.connect` explicitly—even for devices they own. `devices.view`, personal address books, and older device ACLs never automatically grant web remote control access.

| Permission | What It Allows | Requirement |
| :--- | :--- | :--- |
| `web_client.connect` | Start browser remote desktop sessions | None |
| `web_client.file_transfer` | Open dedicated browser file transfer channels | Must have `web_client.connect` in the **same role** |
| `web_client.view_camera` | View remote device cameras in the browser | Must have `web_client.connect` in the **same role** |

- **Same-role requirement & independent scopes**: The server checks the device-group scope of each permission separately. A role that grants file transfer or camera access without `web_client.connect` is rejected, even if the user gets `web_client.connect` from another role.
- **Same checks for list and manual IDs**: All three permissions support either global or per-device-group scope. Connecting from the device list and typing an ID manually go through the exact same check and only allow registered Console devices that are `ACTIVE` with a unique ID. Unknown, disabled, out-of-scope, or duplicate registrations are rejected—duplicate entries are never ignored even if the other duplicate is disabled or outside the role's scope.
- **Native desktop clients are unchanged**: Native RustDesk clients keep using `/api/peers` ACLs as before. These role permissions apply only to Console's browser channel; native TCP/WS connections still depend on RustDesk passwords, remote approval, and native device permissions.
- **What stays inside the encrypted connection**: Web roles never skip remote passwords or remote approval. Because the gateway only checks permissions and forwards the connection, it cannot inspect clipboard transfers, read-only toggles, chat, or other actions inside the encrypted stream—so Console does not offer frontend-only "read-only" buttons as role permissions.

> [!NOTE]
> **File & camera limits and recommended device versions**: File and camera permissions gate Console's dedicated channels (`FILE_TRANSFER=1` / `VIEW_CAMERA=4`), per-device UI buttons, and session authorizations—they do not decrypt the tunnel to filter traffic. Native clients also put the session purpose inside the encrypted login request, which the gateway cannot read or bind to plaintext signaling. If you must strictly block file transfer or camera access, turn off those native permissions on the remote device (`enable-file-transfer` / `enable-camera`) as well. RustDesk `1.4.9` also fixed a scope bug for authenticated restricted sessions (`GHSA-83jc-7j6x-wvj9`), so upgrading remote devices to **1.4.9+** is recommended (devices older than `1.3.9` or not advertising `support_view_camera` are rejected by the web client before starting a camera session).

---

## Session Lifecycle

### Grants, Quotas & Periodic Re-Checks

| Setting | Behavior |
| :--- | :--- |
| **What a grant binds to** | Operator GUID, login JTI, registered device UUID, exact device ID, server config, and purpose (`desktop` / `camera` / `file`) |
| **Tickets & open window** | Two one-time connection tickets valid for **60 seconds**; grants whose relay channel does not open within **120 seconds** are reclaimed |
| **Limits & max duration** | Up to **8 grants per user** and **256 per Console process**; active grants last up to **8 hours**, also capped by login token expiry and (for file sub-sessions) the parent desktop grant |
| **Periodic re-checks** | Checks every **15 seconds** (login token, account status, role scope, device status, UUID/ID match) with a **5-second** cap per check and per sweep |

During normal operation in relay mode (through Console), permission changes take effect within one 15-second check cycle plus the 5-second sweep cap—not instantaneously. If the process pauses or stalls, detection takes longer.

### WebRTC P2P Acceleration & Permission Revocation Limits

WebRTC P2P is off by default (`webrtcEnabled = false`). Only in the default relay mode (through Console) does desktop video and control traffic pass through Console's gateway, allowing the server to close the relay channel directly and cut off active sessions when permissions are revoked, a device is disabled, or an administrator clicks disconnect.

When optional WebRTC P2P acceleration is enabled, the browser and remote device open a direct peer-to-peer DataChannel after signaling and DTLS fingerprint verification. After that, desktop video and control traffic no longer goes through Console. Cutting off a session after revoking permissions then depends on the browser polling `GET /api/web-client/sessions/:guid/status` every 15 seconds and closing its local `RTCPeerConnection` (the server reclaims the grant and logs a close event after 60 seconds with no status poll or browser event report refreshing the active timestamp).

> [!WARNING]
> **Limit on disconnecting active P2P sessions**: With WebRTC P2P enabled, a user who modifies the browser client or ignores status polls can keep an already-open P2P connection running. If your policy requires the server to forcibly cut off active sessions at the network layer when revoking permissions, disabling an account, or running an admin disconnect, keep **WebRTC P2P disabled** and use Console relay.

- **Server requirements for P2P signaling**: Direct signaling only needs `hbbs` to forward full WebRTC SDP Offer/Answer messages and bidirectional Trickle ICE candidates (`IceCandidate`); `hbbr` handles relay fallback and needs no changes. `databk/rustdesk-server` `1.1.1` added basic signaling forwarding, but did not store and deliver return ICE candidates to the caller's `tcp_punch` connection—upgrade to a release with the complete Trickle ICE forwarding fix. Upstream `rustdesk/rustdesk-server` builds without WebRTC signaling support fall back to Console relay automatically.
- **File and camera channels always use Console relay**: Even with WebRTC turned on, file transfer sub-channels and camera sessions stay on Console relay and never open a direct DataChannel, so the server can still cut them off directly.
- **Dedicated status-poll rate limits**: The status-poll route has its own per-session limit (20 requests/minute per session) plus a per-IP aggregate cap so multiple active sessions behind a shared NAT gateway do not accidentally disconnect each other.

### Storage Errors, Cancellation & File Sub-Sessions

- **Stopping sessions on storage timeout**: If the database or audit store stops responding past the timeout limit, Console immediately invalidates all active grants and closes every open channel. Because in-flight TypeORM queries cannot be canceled mid-flight, new grants pause until those queries finish; once they return, the health check recovers without ever reopening closed connections. When closing multiple file sub-channels, Console closes all sockets first and then tries to write the close audit logs afterward so slow logging cannot delay disconnecting other channels.
- **User cancel vs. admin disconnect**: Users can cancel their own sessions. Disconnecting someone else's session requires `devices.disconnect` covering that device's current scope (`audit.view` alone is not enough). Closing a parent desktop session closes all of its file sub-sessions at the same time. Canceling an already-ended session again returns that it has already ended without writing duplicate log entries.
- **Parent session state for file transfers**: For a file grant, an "active" parent session means either the server-side relay channel is open or the server accepted a browser-reported WebRTC P2P takeover (the latter does not mean Console independently observed a live direct connection). It does **not** mean Console verified the remote password. File connections still perform native authentication; browsers may reuse earlier auth material, and browser reports never grant extra trust on the server.

---

## What Audit Logs Cover

Web client audit events are stored in the existing `console_audits` table—no new tables are added. Every record sets `target_type = web_client_session`, with both `target_guid` and `request_id` set to the session grant GUID, and the actor GUID taken from the authenticated server session.

| Source | Logged Events |
| :--- | :--- |
| `server` | Grant allowed/denied, relay channel opened, P2P takeover accepted (with fallback ticket revoked), user cancel, admin disconnect, permissions revoked, expiry, error, and close |
| `browser` | Browser-reported P2P DataChannel open, remote login succeeded/failed, and file upload/download started, finished, or failed |

### Recorded Fields, Privacy & Rate Limits

- **What `after_state` stores**: Only the target ID, registered UUID, purpose, parent session, event name, source, server timestamp, and bounded filename/size/direction fields. When an administrator disconnects a session, both the actor and `closedBy` record that administrator. Denied requests that pass format checks log the requested ID; invalid raw input and details from other users' sessions are never written into denial records.
- **How browser failures are marked**: Browser login failures and file transfer failures are stored with `result = denied` to show the reported failure—do not read this as an authorization block verified by the server.
- **No passwords or file contents**: Passwords, derived credentials, JWTs/JTIs, connection tickets, clipboard text, and file contents are never stored. File events accept only a plain filename (basename) to prevent directory path injection; event names, string lengths, sizes, fields, and submission rates are checked on the server.
- **Browser report quotas**: Each grant allows at most **1,024** browser reports at up to **4 per second**; this endpoint has its own rate limit of **600 requests/minute** so it does not compete with regular API limits.

### Audit Log Limits & Write Failures

- **Browser reports are not server proof**: Events marked `source=browser` come from the browser itself and cannot prove that text was pasted into a remote app, that a file was saved to disk, or that Console verified native login. Network drops, rate limits, and storage errors can cause missing browser events, so do not treat them as a complete content-level audit trail. Existing limits on native public audit reporting remain unchanged.
- **When writing audit logs fails**: If saving the initial grant-allowed record fails, no usable tickets are issued. If saving a denial or close record fails, Console logs a safe diagnostic message without secrets—it never lets a blocked connection through and never extends an already-ended session.

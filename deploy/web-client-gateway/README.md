# Web Client Gateway Deployment

**English** · [简体中文](README.zh-CN.md)

[Home](../../README.md) · [Operations Guide](../../docs/guide.md) · [Web Client Permissions, P2P & Audit](../../docs/web-client-integration.md)

This guide explains how to route browser remote control through Console's Web Client gateway so permissions are checked before reaching `hbbs`/`hbbr`, and how to optionally close direct browser access to `hbbs`/`hbbr` WebSocket ports. When upgrading, update **Console** and **Console Web** together and complete the configuration below so role permissions work as expected.

---

## Step-by-Step Deployment

Using its Console login session, the browser asks for a short-lived, one-time connection ticket bound to the target device and purpose, then connects to the same-origin `/api/web-client/socket` endpoint. The gateway checks the active login JTI, account status, role permissions, and device scope, authorizing desktop and file channels separately. The remote device still asks for its native password or user approval—the gateway only checks permissions and forwards the connection, while remote passwords, screen video, and control traffic stay encrypted end-to-end.

### Step 1: Collect `hbbs`/`hbbr` Addresses and Public Key

First, read your RustDesk server's Base64 public key from the host running `hbbs` (if you deployed with the official Compose `server` profile):

```bash
cat ./data/server/id_ed25519.pub
```

Next, confirm the WebSocket URLs that **Console's backend** will use to reach `hbbs` and `hbbr`:

- **Docker Compose `server` profile (same `docker-compose.yml`)**: Use `ws://hbbs:21118` and `ws://hbbr:21119` (the `rustdesk-console` container already joins the `rustdesk` network).
- **Separate or external RustDesk server**: Use your private/LAN IP (for example `ws://10.0.0.10:21118` and `ws://10.0.0.10:21119`) or TLS WebSocket URLs (`wss://id.example.com/ws/id` and `wss://relay.example.com/ws/relay`).

Only the administrator configures these backend addresses. They are never sent to regular browser users, public `/ws/id` or `/ws/relay` endpoints are not required, and relay addresses received by clients cannot override the administrator's settings.

### Step 2: Configure in Console and Run the Connectivity Test

Sign in as a super administrator and open **Settings → Web Client**:

| Setting | Example Value | Description |
| :--- | :--- | :--- |
| **Enable toggle** | On | When turned on, all other required fields must be filled in and valid |
| **ID server URL** | `ws://hbbs:21118` | `hbbs` WebSocket URL used by the Console backend (`ws://` or `wss://`) |
| **Relay server URL** | `ws://hbbr:21119` | `hbbr` WebSocket URL used by the Console backend (`ws://` or `wss://`) |
| **Server public key** | Output of `cat ./data/server/id_ed25519.pub` | Base64 public key from `hbbs`/`hbbr` |
| **Allowed origins** *(optional)* | `https://console.example.com` | Browser origin(s) allowed to connect; supports multiple entries (newline- or comma-separated) and local `http://localhost`; defaults to **Settings → General Settings → Site Frontend URL** when blank |

Before (or right after) enabling the toggle, click the built-in **Test connectivity** button on the same page. Console tests WebSocket handshakes to `hbbs` and `hbbr` in parallel and issues a 15-second probe ticket so your browser can verify WebSocket Upgrade forwarding to `/api/web-client/socket`.

### Step 3: Configure an Outer HTTPS Reverse Proxy (Full Nginx Example)

Both Console Web's Docker Nginx setup and **v1.8.1+** native frontend binaries already forward WebSocket Upgrades for `/api/web-client/socket` (older native frontend binaries before `v1.8.1` need an outer proxy to route `/api/web-client/socket` directly to the Console backend).

If you put an outer Nginx HTTPS reverse proxy in front of port `21114`, use a complete configuration like the one below so `Origin`, `Upgrade`, `Connection`, and long-lived WebSocket connections are preserved:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name console.example.com;

    ssl_certificate     /etc/letsencrypt/live/console.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/console.example.com/privkey.pem;

    # Console Web UI and regular API traffic
    location / {
        proxy_pass http://127.0.0.1:21114;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }

    # Web Client WebSocket gateway
    location /api/web-client/socket {
        # For native frontend binaries older than v1.8.1, proxy directly to the backend (e.g., http://127.0.0.1:3000)
        proxy_pass http://127.0.0.1:21114;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
```

Test and reload Nginx, then open `https://console.example.com` and run **Test connectivity** in **Settings → Web Client** again to confirm the browser WebSocket Upgrade check succeeds:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

> [!NOTE]
> **Keep tickets out of logs**: Never record tickets in access logs, error pages, or request-body debug logs. Tickets are sent only inside the first WebSocket frame, and login JWTs never enter the remote-control worker.

### Step 4: Assign Web Client Roles to Regular Users

The system owner automatically has full access. For every other user:

1. Open **Roles** as the system owner and create or edit a role.
2. Enable `web_client.connect` (required for browser remote desktop). If users also need file transfer or remote camera viewing, enable `web_client.file_transfer` and/or `web_client.view_camera` inside the **same role**.
3. Set the scope to **Global** or to specific **Device Groups** (both `web_client.connect` and any file/camera permission must cover the target device).
4. Assign the role to target users under **Users**.

- **No implicit permissions**: Device ownership, native device-group ACLs, and `devices.view` never automatically grant web remote control.
- **No automatic changes to existing roles**: Upgrading never adds these new permissions to existing regular roles and does not change existing `/peers` compatibility ACLs. After upgrading, the system owner should review and assign the roles needed.

---

## Optional Hardening: Closing Direct Browser Access to `hbbs`/`hbbr`

Skipping this section does not affect normal web remote control through Console. If you want to stop users from using other browser clients to connect straight to `hbbs`/`hbbr` without going through Console, check **every** public entry point—including legacy `/ws/id`, `/ws/relay`, and WebSocket ports `21118`/`21119`:

- **Close direct browser access to `hbbs`/`hbbr` WebSocket ports**: Keep ports `21118` and `21119` internal to the Docker network, or place them behind a reverse proxy that rejects requests with an `Origin` header.
- **Keep native TCP/UDP ports open**: Leave `21115`, `21116`, and `21117` unchanged so desktop clients keep working normally.
- **Optional desktop WebSocket compatibility**: If desktop clients still connect over WebSocket, the proxy can allow native handshakes that have no `Origin` header. See [`nginx-raw-websocket.conf.example`](nginx-raw-websocket.conf.example) in this directory for a working example—test it with real desktop client versions before going live instead of relying on test scripts.
- **Restrict legacy HTTPS `/ws/id` and `/ws/relay` too**: If your outer HTTPS reverse proxy previously exposed `/ws/id` or `/ws/relay`, reject requests carrying an `Origin` header there as well instead of only restricting `21118`/`21119`. Console's own backend connections to `hbbs`/`hbbr` happen server-to-server and do not send a browser `Origin`.
- **Know the limits of `Origin` checks**: Browsers always send `Origin`, while non-browser tools can omit or forge it. This check only blocks other browser clients from skipping Console—it is not native client authentication, does not replace RustDesk passwords or remote approval, and does not apply Console web roles to native desktop TCP/WS connections.

> [!NOTE]
> Reference: [WebSocket RFC 6455 — Client Requirements & Origin Security Boundary](https://www.rfc-editor.org/rfc/rfc6455.html#section-4.1). Cross-origin requests are not valid gateway connections; Console rejects missing or mismatched `Origin` headers.

### Concrete Docker Compose & Nginx Snippets for Optional Hardening

Keep your existing Console data, RustDesk server data, keys, certificates, and TCP/UDP ports intact. Rather than replacing the entire Compose file blindly, make targeted adjustments like the example below:

1. **Keep `hbbs`/`hbbr` WS ports internal (`expose` only), and optionally publish native WS via Console Web's Nginx**:

   > [!IMPORTANT]
   > Check upstream service names before mounting: [`nginx-raw-websocket.conf.example`](nginx-raw-websocket.conf.example) uses `rustdesk-hbbs:21118` and `rustdesk-hbbr:21119`. If you use the official [`docker-compose.yml`](../../docker-compose.yml) (where services are named `hbbs` and `hbbr`), copy the example file first (`cp deploy/web-client-gateway/nginx-raw-websocket.conf.example deploy/web-client-gateway/nginx-raw-websocket.conf`), replace `rustdesk-hbbs` / `rustdesk-hbbr` with `hbbs` / `hbbr`, and mount that edited file instead.

   ```yaml
   services:
     rustdesk-console-web:
       ports:
         - '21114:80'
         # Only needed if desktop clients still connect to raw WS ports 21118/21119
         - '21118:21118'
         - '21119:21119'
       volumes:
         # Match the upstream names inside this file to your Compose service names (hbbs/hbbr vs rustdesk-hbbs/rustdesk-hbbr)
         - ./deploy/web-client-gateway/nginx-raw-websocket.conf:/etc/nginx/conf.d/20-raw-websocket.conf:ro
       networks:
         - default
         - rustdesk

     hbbs:
       ports:
         - '21115:21115'
         - '21116:21116'
         - '21116:21116/udp'
       expose:
         - '21118'

     hbbr:
       ports:
         - '21117:21117'
       expose:
         - '21119'
   ```

   *(If no desktop clients use raw WS ports `21118`/`21119`, remove `21118:21118` and `21119:21119` from `hbbs`/`hbbr`, keep `expose`, and omit `20-raw-websocket.conf`.)*

2. **Reject browser `Origin` headers on legacy HTTPS `/ws/id` and `/ws/relay` routes** (or remove those `location` blocks completely if nothing uses them):

   ```nginx
   location /ws/id {
       if ($http_origin != "") { return 403; }
       proxy_pass http://127.0.0.1:21118;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_read_timeout 3600s;
       proxy_send_timeout 3600s;
       proxy_buffering off;
   }

   location /ws/relay {
       if ($http_origin != "") { return 403; }
       proxy_pass http://127.0.0.1:21119;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_read_timeout 3600s;
       proxy_send_timeout 3600s;
       proxy_buffering off;
   }
   ```

3. **Verify before switching production**: Relay addresses sent by devices must still match the fixed relay address validation rules. Retain your previous container images and Compose file for rollback, and test your Nginx config and upgrade in staging before rolling out to production.

---

## Rollout Verification

Test each scenario using at least four accounts: the system owner, an account with no web remote-control permissions, an operator scoped to Device Group A, and an operator who only has `web_client.connect`:

| Scenario | Expected Result |
| :--- | :--- |
| User without permissions connects to their own device | Rejected; the worker never opens a connection to the device |
| Group A operator manually enters a Group B device ID | Rejected; matches device list permissions |
| Operator with only `web_client.connect` opens file transfer | Dedicated file channel is rejected; desktop session keeps working |
| Role removed, account disabled, or login revoked mid-session | In relay mode (through Console, default), the server forcibly closes desktop and file channels after re-checking; with WebRTC P2P enabled, only standard browsers disconnect on the 15-second status poll and the server cannot cut an established direct connection at the network layer |
| Device disabled or registered ID changed mid-session | In relay mode (through Console), the server terminates the connection; in WebRTC P2P mode, standard browsers disconnect after the 15-second poll, which cannot stop a modified browser client from keeping the direct channel open |
| Administrator clicks disconnect | Allowed only when the admin holds `devices.disconnect` for that device; in relay mode (through Console) the gateway closes the connection directly, whereas WebRTC P2P revokes the grant and depends on the browser polling status every 15 seconds to disconnect |
| Browser tries connecting directly to legacy public WS/WSS *(if optional hardening is enabled)* | Blocked by the reverse proxy |
| Native TCP and retained native WS | Real desktop clients register and connect normally |
| Audit log check | Records the user, target ID, session ID, source, and close reason, with no passwords or file contents |

> [!WARNING]
> Periodic re-checks have a short delay—revoking permissions does not disconnect instantaneously. Dropped networks, process exits, and expirations never leave reusable tickets behind, and restarting Console invalidates all in-memory tickets. When optional **WebRTC P2P acceleration** is enabled, desktop video and control traffic no longer goes through Console, so the server can only revoke the grant and fallback ticket and wait for standard browsers to poll every 15 seconds and disconnect (grants are reclaimed after 60 seconds without a poll)—**this cannot forcibly cut off a modified client at the network layer**. Keep WebRTC P2P off if strict compliance requires guaranteed server-side cutoff.

---

## What Audit Logs Cover

- **Server-observed vs. browser-reported events**: Under `web_client_session` in Console's audit log, the server records what it directly sees—grants, relay channels opening, accepting a P2P takeover while revoking the fallback ticket (`webrtc_takeover_accepted`), and session closures. P2P DataChannel open events (`webrtc_open`), remote login outcomes, and file transfer outcomes are reported by the browser and tagged `source=browser`; they cannot prove that a P2P channel actually opened, that a remote app ran an action, or that a file was written to disk.
- **Native heartbeat & UUID limits**: This gateway does not change the existing origin-check limits of native public heartbeats and audit uploads, and a registered UUID alone is not a verified hardware identity.
- **Encrypted contents stay private**: The gateway never reads encrypted keyboard/mouse input, clipboard data, chat messages, or recordings. Web roles control desktop and dedicated file connections only—Console does not provide a frontend-only "read-only role."
- **File permission vs. device-side enforcement**: Official RustDesk clients decide the connection purpose from the encrypted `LoginRequest` without binding it to plaintext `hbbs` signaling. If a tampered client with a desktop grant crafts an encrypted file request inside that tunnel, the gateway cannot inspect or block it. When file access must be strictly forbidden, disable native file transfer on the remote device instead of relying only on hiding the web UI.

Source reference: [Pinned official RustDesk connection and purpose authorization implementation](https://github.com/rustdesk/rustdesk/blob/4812a9815bd3c6a93f3ad903f29504168c4930a1/src/server/connection.rs). See also [Web Client Permissions, P2P & Audit](../../docs/web-client-integration.md).

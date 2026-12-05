# Audit Module

This module provides connection auditing and file auditing, used to record and track connection and file transfer activity of RustDesk clients.

## Database Adaptation

This module supports multiple database types and adapts automatically to the database type:

- **SQLite**: Uses `varchar` and `int` types to store enum values
- **PostgreSQL/MySQL**: Can use the `enum` type to store enum values

The current implementation uses SQLite-compatible types (`varchar` and `int`), ensuring it works on all databases.

## Features

- **Connection audit** (`/audit/conn`): Records device connection, disconnection and authorization events
- **File audit** (`/audit/file`): Records file transfer activity (send/receive)
- **Alarm audit** (`/audit/alarm`): Records security alarm events

## Console Audit Actions

Console management operations are stored in `console_audits`. Each audited
endpoint declares a canonical action with `@ConsoleAuditAction()` instead of
recording the HTTP route, so the action stays stable when routes change:

```ts
@Post('users')
@RequirePermission('users.create')
@ConsoleAuditAction('user.create')
createUser(@Body() dto: CreateUserDto) {
  // ...
}
```

Action names follow `<resource>.<verb>` (for example `user.create`,
`device.disconnect`, or `settings.smtp.update`). The first segment is also the
default `target_type`. Target GUIDs are read from `guid`, `uuid`, `id`, or
`jti` path parameters; endpoints can override this with `targetGuidParam`,
`targetGuidBodyField`, or `targetGuidActor`.

Only endpoints decorated with `@ConsoleAuditAction()` are audited. This avoids
noise from legacy read-only endpoints implemented with POST. Endpoints whose
service already writes a detailed audit record keep `@SkipConsoleAudit()`.

Every HTTP request gets a correlation ID that is returned in the
`X-Request-Id` response header and stored as `request_id` on every console
audit written while handling it, including RBAC denials and records written by
services. A well-formed `X-Request-Id` sent by an upstream proxy (1-128
characters from `A-Z a-z 0-9 . _ : -`) is reused; otherwise a UUID is
generated. Events that are not tied to a single HTTP request may set
`requestId` explicitly (web client sessions use the session GUID).

Console audits written while handling an HTTP request also store the
request's `client_ip` and `user_agent` (truncated to 512 characters). By
default `client_ip` is the TCP peer address and forwarded headers are ignored,
because clients can forge them. Behind a reverse proxy set `TRUSTED_PROXY=true`
to use the right-most `X-Forwarded-For` entry instead, which is the address
the proxy directly in front of the console saw; requests without a valid
entry fall back to the peer address. Only enable it when the console is
reachable solely through that proxy. Events recorded outside an HTTP request,
such as scheduled jobs, store `null` for both fields.

The `action` query filter also expands exact historical route-style names, so
`user.create` matches old `POST /api/users` records and `POST /api/users`
matches new `user.create` records.

Main action groups:

- Authentication: `auth.login`, `auth.logout`, `auth.2fa.*`,
  `auth.passkey.*`, `auth.session.revoke`, `auth.password_reset`
- Users and roles: `user.*` (including `user.invitation.accept`),
  `user_role.replace`, `role.*`
- Devices and groups: `device.*`, `device_group.*`
- Address books: `address_book.*`
- Strategies: `strategy.*`
- User groups: `user_group.*`
- Settings: `settings.general.update`, `settings.smtp.*`, `settings.ldap.*`,
  `settings.server_management.update`, `settings.web_client.update`,
  `settings.web_client.probe`
- OIDC providers: `oidc_provider.*`
- Server management: `server.session.disconnect`,
  `server.service.config.update`, `server.service.<action>`,
  `server.bans.update`, `server.peer.release`
- System updates: `system_update.plan`, `system_update.job.create`
- Audit records: `connection_audit.update`
- Web client: service-defined `web_client.*` events such as
  `web_client.request_denied`, `web_client.request_allowed`,
  `web_client.gateway_open`, and `web_client.session_ended`
- Custom client: `custom_client.build.create`, `custom_client.build.delete`,
  `custom_client.logo.upload`, `custom_client.logo.delete`,
  `custom_client.settings.update`

## Database Table Structure

### connection_audits (connection audit table)
- `id`: Primary key
- `deviceId`: Device ID
- `deviceUuid`: Device UUID (base64 encoded)
- `connId`: Connection ID (optional)
- `sessionId`: Session ID (optional)
- `ip`: Client IP address
- `action`: Action type ('new' | 'close')
- `peerId`: Peer device ID (optional)
- `peerName`: Peer device name (optional)
- `type`: Connection type (0-4)
  - 0: Remote control
  - 1: File transfer
  - 2: Port forwarding
  - 3: Camera
  - 4: Terminal
- `createdAt`: Creation time
- `requestedAt`: Connection request time (action = 'open')
- `establishedAt`: Connection established time (action = 'established')
- `closedAt`: Connection closed time (action = 'close')
- `nonce`: Deduplication unique identifier (optional; the client sends the same value when retrying, and the server deduplicates on it)
- `connAuditRef`: Controlling-side user attribution reference (optional)
- `primaryAuth`: Primary authentication method (optional, 0=None, 1=Click, 2=TemporaryPassword, 3=PermanentPassword, 4=SwitchSides)
- `twoFactor`: Two-factor authentication method (optional, 0=None, 1=Totp, 2=TrustedDevice)

### file_audits (file audit table)
- `id`: Primary key
- `deviceId`: Device ID
- `deviceUuid`: Device UUID (base64 encoded)
- `peerId`: Peer device ID
- `connId`: Connection ID (optional)
- `type`: Transfer type (0: send | 1: receive)
- `path`: File path (optional)
- `isFile`: Whether it is a file (true/false)
- `clientIp`: Client IP address
- `clientName`: Client name
- `fileCount`: Total number of files
- `files`: File list (at most 10, sorted by size) - JSON format: [['file name', size], ...]
- `createdAt`: Creation time
- `nonce`: Deduplication unique identifier (optional; the client sends the same value when retrying, and the server deduplicates on it)

### alarm_audits (alarm audit table)
- `id`: Primary key
- `deviceId`: Device ID
- `deviceUuid`: Device UUID (base64 encoded)
- `typ`: Alarm type (0-10)
  - 0: IP whitelist violation
  - 1: More than 30 attempts
  - 2: 6 attempts within 1 minute
  - 6: Too many attempts from an IPv6 prefix
  - 7: Terminal OS login backoff
  - 8: Terminal OS login concurrency limit exceeded
  - 9: Session scope violation
  - 10: ID whitelist violation
- `infoId`: Device ID in the alarm info (optional)
- `infoIp`: IP address in the alarm info
- `infoName`: Device name in the alarm info (optional)
- `createdAt`: Creation time
- `connId`: Connection ID (optional)
- `nonce`: Deduplication unique identifier (optional; the client sends the same value when retrying, and the server deduplicates on it)
- `connAuditRef`: Controlling-side user attribution reference (optional; only carried by IP whitelist and ID whitelist alarms)

## API Endpoints

### 1. Connection Audit Endpoint

**Endpoint**: `POST /audit/conn`

**Request body**:
```json
{
  "id": "device ID",
  "uuid": "device UUID (base64 encoded)",
  "conn_id": "connection ID",
  "session_id": "session ID",
  "ip": "client IP address",
  "action": "new",
  "peer": ["peer ID", "peer name"],
  "type": 0,
  "nonce": "deduplication unique identifier (UUID)",
  "conn_audit_ref": "controlling-side user attribution reference",
  "primary_auth": 0,
  "two_factor": 0
}
```

**Trigger scenarios**:
- When a connection is created: `action: "new"` + IP address -> records the `requestedAt` time
- When a connection is established: `action: ""` or omitted -> records the `establishedAt` time
- When a connection is closed: `action: "close"` -> records the `closedAt` time
- When login authorization succeeds: includes peer info and connection type

**Response**:
```json
{
  "message": "Connection audit recorded successfully",
  "status": "success",
  "data": {
    "id": 1,
    "deviceId": "device ID",
    "deviceUuid": "device UUID",
    "connId": "connection ID",
    "sessionId": "session ID",
    "ip": "client IP address",
    "action": "new",
    "peerId": "peer ID",
    "peerName": "peer name",
    "type": 0,
    "createdAt": "2024-01-01T00:00:00.000Z",
    "requestedAt": "2024-01-01T00:00:00.000Z",
    "establishedAt": "2024-01-01T00:00:05.000Z",
    "closedAt": "2024-01-01T00:10:00.000Z"
  }
}
```

### 2. File Audit Endpoint

**Endpoint**: `POST /audit/file`

**Request body**:
```json
{
  "id": "device ID",
  "uuid": "device UUID (base64 encoded)",
  "peer_id": "peer device ID",
  "type": 0,
  "path": "file path",
  "is_file": true,
  "info": {
    "ip": "client IP",
    "name": "client name",
    "num": 2,
    "files": [
      ["file name 1", 1024],
      ["file name 2", 2048]
    ]
  }
}
```

**Trigger scenarios**:
- Sending a file remotely: `type: 0`
- Receiving a file remotely: `type: 1`
- Clipboard file transfer

**Response**:
```json
{
  "message": "File audit recorded successfully",
  "status": "success",
  "data": {
    "id": 1,
    "deviceId": "device ID",
    "deviceUuid": "device UUID",
    "peerId": "peer device ID",
    "type": 0,
    "path": "file path",
    "isFile": true,
    "clientIp": "client IP",
    "clientName": "client name",
    "fileCount": 2,
    "files": [
      ["file name 1", 1024],
      ["file name 2", 2048]
    ],
    "createdAt": "2024-01-01T00:00:00.000Z"
  }
}
```

### 3. Alarm Audit Endpoint

**Endpoint**: `POST /audit/alarm`

**Request body**:
```json
{
  "id": "device ID",
  "uuid": "device UUID (base64 encoded)",
  "typ": 0,
  "info": {
    "ip": "192.168.1.1",
    "reason": "IP whitelist violation"
  }
}
```

**Alarm types**:
- `0`: IP whitelist violation
- `1`: More than 30 attempts
- `2`: 6 attempts within 1 minute
- `6`: Too many attempts from an IPv6 prefix
- `7`: Terminal OS login backoff
- `8`: Terminal OS login concurrency limit exceeded
- `9`: Session scope violation
- `10`: ID whitelist violation

**Trigger scenarios**:
- IP whitelist violation detection
- Login attempt count exceeded
- Multiple attempts in a short time
- Abnormal access from an IPv6 prefix
- Abnormal terminal OS login
- Session scope permission violation
- ID whitelist violation detection

**Response**:
```json
{
  "message": "Alarm audit recorded successfully",
  "status": "success",
  "data": {
    "id": 1,
    "deviceId": "device ID",
    "deviceUuid": "device UUID",
    "typ": 0,
    "info": {
      "ip": "192.168.1.1",
      "reason": "IP whitelist violation"
    },
    "createdAt": "2024-01-01T00:00:00.000Z"
  }
}
```

## Usage Examples

### Testing connection audit with curl

```bash
curl -X POST http://localhost:3000/audit/conn \
  -H "Content-Type: application/json" \
  -d '{
    "id": "device123",
    "uuid": "uuid123",
    "conn_id": "conn123",
    "session_id": "session123",
    "ip": "192.168.1.1",
    "action": "new",
    "peer": ["peer123", "peerName"],
    "type": 0
  }'
```

### Testing file audit with curl

```bash
curl -X POST http://localhost:3000/audit/file \
  -H "Content-Type: application/json" \
  -d '{
    "id": "device123",
    "uuid": "uuid123",
    "peer_id": "peer123",
    "type": 0,
    "path": "/path/to/file",
    "is_file": true,
    "info": {
      "ip": "192.168.1.1",
      "name": "clientName",
      "num": 2,
      "files": [
        ["file1.txt", 1024],
        ["file2.txt", 2048]
      ]
    }
  }'
```

### Testing alarm audit with curl

```bash
curl -X POST http://localhost:3000/audit/alarm \
  -H "Content-Type: application/json" \
  -d '{
    "id": "device123",
    "uuid": "uuid123",
    "typ": 0,
    "info": {
      "ip": "192.168.1.1",
      "reason": "IP whitelist violation"
    }
  }'
```

## Notes

1. **File count limit**: The file audit endpoint records at most 10 files (sorted by size)
2. **Validation**: All requests are validated automatically to ensure the data format is correct
3. **Timestamps**: All audit records automatically record their creation time
4. **Database**: Uses a SQLite database; data is stored in the `rustdesk-console.db` file

## Testing

Run the audit module tests:

```bash
npm run test -- audit
```

Run all tests:

```bash
npm run test
```

## Related Files

- `audit.controller.ts`: Controller layer, handles HTTP requests
- `audit.service.ts`: Service layer, handles business logic
- `audit.module.ts`: Module configuration
- `dto/`: Data transfer object definitions
- `entities/`: Database entity definitions
- `audit.controller.spec.ts`: Unit tests

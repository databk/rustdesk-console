# Logging & Troubleshooting

**English** · [简体中文](logging.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

How to configure RustDesk Console backend logs, read log output, run common troubleshooting commands, and follow logging conventions when contributing code.

> [!NOTE]
> The backend sends all logs to `stdout` through NestJS's built-in logger. For Docker Compose deployments, view logs with `docker compose logs rustdesk-console` (or `docker logs <container>` for standalone Docker).

---

## Configuration

| Variable | Values | Default | Effect |
| :--- | :--- | :--- | :--- |
| `LOG_LEVEL` | `verbose`, `debug`, `log` (alias `info`), `warn` (alias `warning`), `error`, `fatal` | `log` | Minimum level printed. Setting `debug` turns on per-request and per-device details such as every heartbeat. |
| `DB_LOG` | `off`, `errors`, `queries` | `errors` | Database logging mode. `errors` logs failed and slow queries; `queries` prints every SQL statement at `debug` level (also requires `LOG_LEVEL=debug`). |
| `DB_SLOW_QUERY_MS` | Milliseconds (`0` to disable) | `1000` | Queries taking longer than this threshold are logged as slow. |

On startup, Console prints the active log level:

```text
LOG [Bootstrap] Log level: log (set LOG_LEVEL=debug for diagnostic output)
```

> [!IMPORTANT]
> **Automatic redaction**: Query parameters, request bodies, and URL query strings are never logged because they may contain passwords, tokens, or OIDC authorization codes. Values quoted inside database error messages are replaced with `?`.

---

## How to Enable Debug Logging (Docker Compose)

1. **Edit `.env`** in your Docker Compose directory to turn on debug logs (and optionally log all SQL queries or lower the slow-query threshold):

   ```dotenv
   LOG_LEVEL=debug
   # Optional: print every SQL query and flag queries slower than 500 ms
   DB_LOG=queries
   DB_SLOW_QUERY_MS=500
   ```

2. **Apply the change** so Docker recreates the `rustdesk-console` container with the new environment variables:

   ```bash
   docker compose up -d
   ```

3. **Watch live logs** while reproducing the issue:

   ```bash
   docker compose logs -f --tail 100 rustdesk-console
   ```

4. **Switch back once troubleshooting is done**: change `.env` back to `LOG_LEVEL=log` and `DB_LOG=errors` (and remove or restore `DB_SLOW_QUERY_MS=1000`), then run `docker compose up -d` again so high-volume debug output does not fill disk space.

---

## Log Categories

| Context | Level Rules & Details |
| :--- | :--- |
| **HTTP requests (`[HTTP]`)** | One line per request showing method, path, status code, duration, and client IP. Successful requests, `401`, and `404` log at `debug`; other `4xx` and all `5xx` log at `warn`. If a client disconnects before a response is sent, the line logs at `debug` with the status marked as `aborted`. Unhandled errors are also logged with a stack trace at `error`. |
| **Database (`[Database]`)** | Failed queries and slow queries log at `warn`. Unique-constraint conflicts log at `debug` because the app handles them directly (usually returning `409`, which appears in the `[HTTP]` line). |
| **Services (`[<ServiceName>]`)** | Each service logs under its own class name, such as `[HeartbeatService]` or `[LdapService]`. |

---

## Troubleshooting Examples

Run these commands from your Docker Compose directory (if you run standalone Docker without Compose, replace `docker compose logs rustdesk-console` with `docker logs <container>`):

```bash
# Only warnings and errors
docker compose logs rustdesk-console 2>&1 | grep -E ' (WARN|ERROR) '

# Failed HTTP requests (non-200 responses)
docker compose logs rustdesk-console 2>&1 | grep '\[HTTP\]' | grep -v ' 200 '

# Everything related to one device
docker compose logs rustdesk-console 2>&1 | grep '<device-uuid>'

# Follow the latest 200 lines in real time
docker compose logs -f --tail 200 rustdesk-console
```

> [!TIP]
> When diagnosing a client or device issue, follow [How to Enable Debug Logging (Docker Compose)](#how-to-enable-debug-logging-docker-compose), reproduce the problem, and switch `LOG_LEVEL` back to `log` afterward.

---

## Guidelines for Contributors

Use NestJS's built-in logger in every class that needs to log:

```ts
private readonly logger = new Logger(MyService.name);
```

Direct `console.*` calls are blocked by ESLint so `LOG_LEVEL` controls output consistently across the codebase. Pick the log level based on who needs to see the message:

| Level | When to Use |
| :--- | :--- |
| `error` | An operation failed and requires investigation. Pass the stack trace with `errorTrace()`: `this.logger.error('Sync failed', errorTrace(error))` (from `src/common/logging/error-trace.ts`). |
| `warn` | Failures, rate limits, or retries worth checking (such as failed logins, unreachable services, or retries). |
| `log` | State changes an administrator cares about: startup, settings changes, create/update/delete actions, finished background jobs. |
| `debug` | High-frequency per-request or per-device details (heartbeats, sysinfo uploads). |
| `verbose` | Most detailed low-level debug output for local development. |

### Safety & Readability Rules

- **Include IDs**: Log user GUIDs, device IDs, or job IDs so related lines are easy to trace together.
- **Never log secrets**: Never log passwords, tokens, keys, or raw request bodies.
- **Sanitize untrusted input**: Wrap any text from an unauthenticated client (such as a submitted username) with `logSafe()` from `src/common/logging/log-safe.ts`, which strips line breaks and trims long values.
- **Keep audit logs separate**: Application logs help with troubleshooting, but they do not replace the audit log.

# 日志与排障指南

[English](logging.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](guide.zh-CN.md)

介绍 RustDesk Console 后端的日志配置项、各模块输出说明、常用排障命令，以及开发贡献时的日志规范。

> [!NOTE]
> 后端通过 NestJS 内置 Logger 把所有日志输出到标准输出（`stdout`）。Docker Compose 部署直接用 `docker compose logs rustdesk-console` 查看（单独使用 `docker run` 启动时可用 `docker logs <container>`）。

---

## 配置项

| 环境变量 | 可选值 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `LOG_LEVEL` | `verbose`、`debug`、`log`（别名 `info`）、`warn`（别名 `warning`）、`error`、`fatal` | `log` | 最低输出级别。设为 `debug` 后会打印每次请求和每台设备的详细信息（例如每次心跳）。 |
| `DB_LOG` | `off`、`errors`、`queries` | `errors` | 数据库日志开关。`errors` 记录报错查询和慢查询；`queries` 会在 `debug` 级别输出每一条 SQL（需同时设置 `LOG_LEVEL=debug`）。 |
| `DB_SLOW_QUERY_MS` | 毫秒数（设为 `0` 关闭） | `1000` | 执行耗时超过此阈值的查询将记录为慢查询。 |

启动时会打印当前生效的日志级别：

```text
LOG [Bootstrap] Log level: log (set LOG_LEVEL=debug for diagnostic output)
```

> [!IMPORTANT]
> **敏感信息自动隐藏**：查询参数、请求体和 URL 查询字符串绝不会写入日志，避免泄露密码、令牌或 OIDC 授权码。数据库报错信息里带引号的具体值也会被替换成 `?`。

---

## 快速开启调试日志（Docker Compose 示例）

1. **编辑 `.env` 文件**（位于你的 Docker Compose 目录下），开启 `debug` 日志；如需排查 SQL 问题，可一并开启全量查询日志或调低慢查询阈值：

   ```dotenv
   LOG_LEVEL=debug
   # 可选：打印每一条 SQL，并将慢查询告警阈值调为 500 毫秒
   DB_LOG=queries
   DB_SLOW_QUERY_MS=500
   ```

2. **让新配置生效**（重新创建 `rustdesk-console` 容器）：

   ```bash
   docker compose up -d
   ```

3. **实时查看日志**，同时复现问题：

   ```bash
   docker compose logs -f --tail 100 rustdesk-console
   ```

4. **排查完成后及时恢复默认级别**：将 `.env` 恢复为 `LOG_LEVEL=log` 与 `DB_LOG=errors`（如曾调整，亦请将 `DB_SLOW_QUERY_MS` 恢复为 `1000`），并再次执行 `docker compose up -d`，避免大量调试日志持续占用磁盘空间。

---

## 各类日志说明

| 日志标签 | 级别与输出内容 |
| :--- | :--- |
| **HTTP 请求（`[HTTP]`）** | 每个请求输出一行，包含方法、路径、状态码、耗时与客户端地址。成功请求、`401` 与 `404` 记为 `debug` 级别；其余 `4xx` 与所有 `5xx` 记为 `warn` 级别。若客户端在收到响应前主动断开，该条日志以 `debug` 级别记录，状态标注为 `aborted`。未捕获异常另以 `error` 级别附带完整堆栈输出。 |
| **数据库（`[Database]`）** | 报错查询与慢查询记为 `warn` 级别。唯一约束冲突记为 `debug` 级别，由应用代码直接处理（通常返回 `409`，并在对应的 `[HTTP]` 日志行中体现）。 |
| **业务模块（`[<ServiceName>]`）** | 各服务以其类名作为日志标签，例如 `[HeartbeatService]` 或 `[LdapService]`。 |

---

## 常用排障命令

在 Docker Compose 目录下执行以下命令（若为单独 `docker run` 启动的容器，将 `docker compose logs rustdesk-console` 替换为 `docker logs <container>`）：

```bash
# 仅查看警告与错误
docker compose logs rustdesk-console 2>&1 | grep -E ' (WARN|ERROR) '

# 查看失败的 HTTP 请求（非 200 响应）
docker compose logs rustdesk-console 2>&1 | grep '\[HTTP\]' | grep -v ' 200 '

# 追踪指定设备的全部日志
docker compose logs rustdesk-console 2>&1 | grep '<device-uuid>'

# 实时跟踪最近 200 行日志
docker compose logs -f --tail 200 rustdesk-console
```

> [!TIP]
> 排查客户端或设备问题时，可按上述 [快速开启调试日志（Docker Compose 示例）](#快速开启调试日志docker-compose-示例) 临时开启 `LOG_LEVEL=debug`，复现问题后及时恢复为 `log`。

---

## 开发者日志规范

在所有需要输出日志的类中，统一使用 NestJS 内置 Logger：

```ts
private readonly logger = new Logger(MyService.name);
```

ESLint 已禁止直接调用 `console.*`，以确保 `LOG_LEVEL` 在整个项目中统一生效。请按日志受众选择合适级别：

| 级别 | 适用场景 |
| :--- | :--- |
| `error` | 操作失败且需要排查处理。通过 `errorTrace()` 传入异常堆栈：`this.logger.error('Sync failed', errorTrace(error))`（位于 `src/common/logging/error-trace.ts`）。 |
| `warn` | 需关注的失败、限流或重试事件（如登录失败、外部服务无法连接）。 |
| `log` | 管理员关注的状态变更：服务启动、配置修改、数据增删改、后台任务完成等。 |
| `debug` | 高频出现的单次请求或单台设备明细（心跳、sysinfo 上报等）。 |
| `verbose` | 仅用于本地开发排查的底层详细调试日志。 |

### 安全与排查习惯

- **附带关键 ID**：日志中尽量附带用户 GUID、设备 ID 或任务 ID，便于关联排查上下文记录。
- **严禁记录敏感数据**：切勿输出密码、令牌、密钥或原始请求体。
- **清理未登录客户端输入**：凡来自未登录客户端的输入（如提交的用户名），均须先经 `src/common/logging/log-safe.ts` 中的 `logSafe()` 处理，移除换行符并截断超长内容。
- **区分审计日志**：系统日志仅用于排障，不能替代审计日志。

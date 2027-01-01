# 数据库迁移说明

[English](database-migrations.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](guide.zh-CN.md)

介绍 SQLite、MySQL 和 MariaDB 在 RustDesk Console 中的 TypeORM 数据库迁移用法，包括升级步骤、多实例部署、旧库自动衔接迁移以及新迁移脚本的编写方式。

> [!IMPORTANT]
> 服务端对所有数据库都使用 TypeORM 迁移管理表结构，启动时**绝不会**自动同步表结构（`synchronize`）。只要还有未执行的迁移，程序就会拒绝启动。

---

## 支持的数据库引擎

| 数据库引擎 | 最低版本 | 关键要求与说明 |
| :--- | :--- | :--- |
| **SQLite** | 内置 | 只能运行**单个写入进程**。备份时请先停止服务，连同 WAL 文件一起复制 `DATA_DIR` 里的数据库文件，或使用 SQLite 在线备份 API。 |
| **MySQL** | `8.0.13+` | 需要 `8.0.13` 及以上版本来支持函数唯一索引——既允许建多个普通用户组，又保证全库只能有一个默认用户组。 |
| **MariaDB** | `10.6+`（`DB_TYPE=mariadb`） | 必须设置 `DB_TYPE=mariadb`，让 TypeORM 使用专用的 MariaDB 方言（用 MySQL 方言连 MariaDB 会误报数据库表结构不一致）。由于 MariaDB 不支持对表达式建索引，单默认用户组规则改用迁移创建的持久化生成列 `user_groups.isDefaultKey` 和唯一索引 `UQ_user_groups_default_key` 来实现。 |

---

## 部署或升级

1. **停止写入并做好可恢复的备份**：

   **SQLite（Docker Compose 部署）**——先停止 `rustdesk-console`，再完整复制 `./data` 目录（包含 `rustdesk-console.db` 以及所有 `-wal`、`-shm`、`-journal` 附属文件）：

   ```bash
   docker compose stop rustdesk-console && cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)"
   ```

   *（非 Docker 的 SQLite 部署，请先停止 Console 进程，连同 `-wal`/`-shm`/`-journal` 文件一起复制 `DATA_DIR` 目录，或使用 SQLite 在线备份 API。）*

   **MySQL / MariaDB**——导出一份一致性逻辑备份，并确认生成的 `.sql` 文件非空且可恢复：

   ```bash
   mysqldump -h 127.0.0.1 -u rustdesk_console -p \
     --single-transaction --routines --triggers \
     rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
   ```

2. **部署新版本，并在启动应用实例前单独执行一次迁移**：

   ```bash
   # Docker Compose 部署
   docker compose pull rustdesk-console
   docker compose run --rm rustdesk-console node dist/main.js migrate

   # 源码构建部署
   node dist/main.js migrate

   # 独立可执行文件
   ./rustdesk-console migrate
   ```

3. **确认迁移状态后再启动服务**：

   ```bash
   # Docker Compose 部署（确认没有待执行迁移后再启动）
   docker compose run --rm rustdesk-console node dist/main.js show-migrations
   docker compose up -d

   # 源码构建 / 独立可执行文件
   node dist/main.js show-migrations
   ./rustdesk-console show-migrations
   ```

### Docker 与多实例部署

- **官方 Docker 镜像（单实例）**：默认在启动服务端进程前自动执行迁移命令（`DB_MIGRATE_ON_START=1`）。
- **共享 MySQL / MariaDB 的多副本部署**：按以下 3 步升级，避免多个副本并发执行迁移：
  1. 使用新镜像运行一次临时迁移容器：

     ```bash
     docker compose pull rustdesk-console
     docker compose run --rm rustdesk-console node dist/main.js migrate
     ```

  2. 在各应用副本的 `.env` 中关闭启动自动迁移：

     ```dotenv
     DB_MIGRATE_ON_START=0
     ```

  3. 启动或滚动更新所有应用副本：

     ```bash
     docker compose up -d
     ```

- **防并发保护**：MySQL 与 MariaDB 迁移命令会自动获取数据库并发锁。若同时触发了两次迁移，后启动的任务最多等待 **120 秒** 以待首个任务完成，超时未获取锁则报错退出。
- **SQLite 部署**：始终仅运行单个写入进程。

### MariaDB 10.6+ 配置示例（`.env`）

在 `.env` 中显式设置 `DB_TYPE=mariadb`，使 TypeORM 使用 MariaDB 方言（若数据库位于容器网络内，请将 `DB_HOST` 替换为对应主机名或服务名）：

```dotenv
DB_TYPE=mariadb
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=rustdesk_console
DB_PASSWORD=your-strong-password
DB_DATABASE=rustdesk_console
```

---

## 旧数据库自动衔接迁移与修复

此前通过 `synchronize: true` 创建的旧版数据库，在升级时会自动衔接至迁移管理。具体处理方式取决于当前表结构状态及库中是否已存在迁移记录表：

| 检测到的情况 | 处理方式 |
| :--- | :--- |
| **表结构与当前版本完全一致** | 直接自动登记初始迁移记录，不重建任何表。 |
| **表结构不一致，且无迁移记录表** | 登记初始迁移记录前，执行一次保留数据的自动修复：补齐缺失的表与列，并将 1.9 之前通过列定义创建的表级 `UNIQUE` 约束重建为当前实体定义的唯一索引。 |
| **存在代码未定义的额外列** | 拒绝自动修复——此类情况需编写显式迁移脚本，以确保相关列数据不丢失。 |
| **MySQL 8 上次同步中断留下的不完整结构** | 仅执行**补齐类语句**（补建旧版本在 MySQL 8 自动同步中断时遗漏的表、索引与外键）；若涉及删除或破坏性变更，则自动中止并等待人工处理。 |
| **表结构不一致，且已有迁移记录表** | 立即中止，不登记初始迁移记录。请先在备份副本上排查并修复结构差异，再重新执行。 |

> [!WARNING]
> **升级前务必备份，并留意 MySQL DDL 特性**：每次升级前均须保留可恢复的备份，以便异常时回退。MySQL 的建表/改表（DDL）语句可能脱离事务隐式提交；若迁移中途报错，请先检查数据库状态，必要时恢复备份再重试。迁移中的 `down` 方法仅作为可审查的辅助回滚工具，不可替代备份。初始建表迁移特意禁止回滚（revert），以防误删全部业务数据。

---

## 编写新的迁移脚本

修改实体定义后，基于旧版表结构的临时副本生成迁移草稿，仔细审查生成的 SQL，再将迁移文件随代码变更一并提交：

```bash
npm run migration:generate -- src/migrations/MeaningfulName
```

### 编写注意事项

- **覆盖所有数据库方言（`DB_TYPE`）**：CLI 数据源按 `DB_TYPE` 选择 SQLite、MySQL 或 MariaDB，TypeORM 每次仅生成当前指定方言的 SQL。请分别为每种数据库生成并审查草稿，再通过 `queryRunner.connection.options.type` 合并至同一迁移类；MySQL 与 MariaDB 通用语法可使用 `src/database/mysql-dialect.ts` 中的 `isMySqlFamily()`。
- **静态注册迁移类**：每个新建的迁移类均须登记至 `src/database/data-source-options.ts`，以确保独立可执行文件（SEA）将全部迁移打包在内。服务端与 CLI 共用 `src/database/entities.ts` 的实体列表及 `src/database/data-source-options.ts` 的数据源配置。
- **保留原有数据并覆盖双路径测试**：重命名列或重建 SQLite 表时，须显式迁移原有数据；编写完成后应分别在含真实数据的备份库与全新空库上验证迁移。
- **保留 MariaDB 默认组索引**：MariaDB 不支持表达式索引，单默认用户组规则依赖迁移 `SupportMariaDbDefaultGroupIndex1794700800000` 创建的生成列 `user_groups.isDefaultKey` 与唯一索引 `UQ_user_groups_default_key`。因 TypeORM 实体未声明该列，`src/database/schema-diff.ts` 在校验 MariaDB 表结构差异时会专门忽略涉及该列与该索引的语句；审查生成的 MariaDB 迁移草稿时，请务必保留这两项。
- **切勿修改已发布的迁移文件**：已随版本发布的迁移文件应保持不变，后续表结构变更请新增迁移文件。

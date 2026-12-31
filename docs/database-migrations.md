# Database Migrations

**English** · [简体中文](database-migrations.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

How TypeORM database migrations work across SQLite, MySQL, and MariaDB — including upgrades, multi-instance deployments, automatic migration setup for existing databases, and writing new migrations.

> [!IMPORTANT]
> The server uses TypeORM migrations for every database engine and **never** runs schema auto-sync (`synchronize`) at startup. If any migration is still pending, the app refuses to start.

---

## Supported Database Engines

| Engine | Minimum Version | Key Requirements & Notes |
| :--- | :--- | :--- |
| **SQLite** | Bundled | Run a **single writer process** only. To back up, stop the server and copy the database file in `DATA_DIR` (including WAL sidecar files), or use SQLite's online backup API. |
| **MySQL** | `8.0.13+` | Requires `8.0.13+` for the functional unique index that allows multiple regular user groups while ensuring only one default group exists. |
| **MariaDB** | `10.6+` (`DB_TYPE=mariadb`) | Must set `DB_TYPE=mariadb` so TypeORM uses its MariaDB dialect (using the MySQL dialect against MariaDB causes false schema mismatches). Because MariaDB cannot index expressions, the single-default-group rule uses the migration-managed persisted generated column `user_groups.isDefaultKey` and unique index `UQ_user_groups_default_key`. |

---

## Deploy or Upgrade

1. **Stop writes and take a restorable backup**:

   **SQLite (Docker Compose)** — stop `rustdesk-console` and copy the entire `./data` directory (including `rustdesk-console.db` and any `-wal`, `-shm`, or `-journal` files):

   ```bash
   docker compose stop rustdesk-console && cp -a ./data "./data-backup-$(date +%Y%m%d-%H%M%S)"
   ```

   *(For non-Docker SQLite deployments, stop Console and copy `DATA_DIR` along with any `-wal`/`-shm`/`-journal` files, or use SQLite's online backup API.)*

   **MySQL / MariaDB** — take a consistent logical backup and confirm the `.sql` file is non-empty and restorable:

   ```bash
   mysqldump -h 127.0.0.1 -u rustdesk_console -p \
     --single-transaction --routines --triggers \
     rustdesk_console > "backup-$(date +%Y%m%d-%H%M%S).sql"
   ```

2. **Deploy the new version and run migrations once** before starting application instances:

   ```bash
   # Docker Compose
   docker compose pull rustdesk-console
   docker compose run --rm rustdesk-console node dist/main.js migrate

   # Built from source
   node dist/main.js migrate

   # Standalone executable
   ./rustdesk-console migrate
   ```

3. **Verify migration status and start the server**:

   ```bash
   # Docker Compose (confirm no migrations remain pending, then start)
   docker compose run --rm rustdesk-console node dist/main.js show-migrations
   docker compose up -d

   # Built from source / standalone executable
   node dist/main.js show-migrations
   ./rustdesk-console show-migrations
   ```

### Docker & Multi-Instance Deployments

- **Official Docker image (single instance)**: Runs the migration command automatically on container startup (`DB_MIGRATE_ON_START=1` by default) before launching the server process.
- **Multiple replicas sharing MySQL / MariaDB**: Follow this 3-step rollout so replicas do not race on schema changes:
  1. Run a single one-off migration container using the new image:

     ```bash
     docker compose pull rustdesk-console
     docker compose run --rm rustdesk-console node dist/main.js migrate
     ```

  2. Disable startup auto-migration in `.env` on every application replica:

     ```dotenv
     DB_MIGRATE_ON_START=0
     ```

  3. Start or update all application replicas:

     ```bash
     docker compose up -d
     ```

- **Concurrency protection**: MySQL and MariaDB migration commands acquire a database lock. If a second migration runs by mistake at the same time, it waits up to **120 seconds** for the first job to finish, then fails if it still cannot acquire the lock.
- **SQLite**: Always run a single writer process.

### MariaDB 10.6+ Configuration (`.env`)

Set `DB_TYPE=mariadb` explicitly in `.env` so TypeORM uses the MariaDB dialect (replace `DB_HOST` with your database host or Docker service name):

```dotenv
DB_TYPE=mariadb
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USERNAME=rustdesk_console
DB_PASSWORD=your-strong-password
DB_DATABASE=rustdesk_console
```

---

## Automatic Migration Setup for Existing Databases

Existing databases that were originally created with `synchronize: true` are switched over to migrations automatically during upgrade. What happens depends on your current tables and whether a migration history table already exists:

| Detected State | Behavior |
| :--- | :--- |
| **Tables match current entities** | Registers the initial migration directly without recreating any tables. |
| **Schema mismatch & no migration history table** | Runs a one-time, data-preserving repair before registering the initial migration: adds missing tables and columns, and rebuilds pre-1.9 table-level `UNIQUE` constraints (previously defined via column definitions) into the unique indexes declared by current entities. |
| **Extra undefined columns present** | Refuses automatic repair — write an explicit migration that preserves the data instead. |
| **MySQL 8 incomplete schema left by an interrupted sync** | Applies **additive statements only** (missing tables, indexes, and foreign keys left behind when older releases failed mid-sync on MySQL 8). If any destructive statement is needed, it stops automatically so you can inspect and fix it safely. |
| **Schema mismatch & migration history table exists** | Stops without registering the initial migration. Inspect and fix a backup copy before retrying. |

> [!WARNING]
> **Back up before upgrading & MySQL DDL behavior**: Always take a restorable backup so you can roll back if an error occurs. MySQL DDL statements can commit outside a transaction — if a migration fails partway through, inspect the database and restore your backup if needed before retrying. Treat migration `down` methods as reviewable helpers, not a replacement for backups. The initial migration intentionally cannot be reverted because doing so would wipe all application data.

---

## Writing New Migrations

After changing entity definitions, generate a draft migration against a disposable copy of the old database, review the generated SQL carefully, and commit the migration alongside your code changes:

```bash
npm run migration:generate -- src/migrations/MeaningfulName
```

### Authoring Rules

- **Cover all database types (`DB_TYPE`)**: `DB_TYPE` picks SQLite, MySQL, or MariaDB for the CLI data source, and TypeORM emits SQL only for the active one. Generate and review a draft for **each** database type, then combine them in one migration class branched on `queryRunner.connection.options.type`. Use `isMySqlFamily()` from `src/database/mysql-dialect.ts` for syntax shared between MySQL and MariaDB.
- **Register migrations statically**: Add every new migration class to `src/database/data-source-options.ts`. This static list ensures standalone executables (SEA) bundle all migrations. Both the server and CLI share the entity list in `src/database/entities.ts` and data source options in `src/database/data-source-options.ts`.
- **Keep existing data & test both paths**: Explicitly preserve data when renaming columns or rebuilding SQLite tables. Test your migration on a database copy with real data as well as on a fresh empty database.
- **Keep the MariaDB default-group index**: Because MariaDB cannot index expressions, the single-default-group rule relies on the `user_groups.isDefaultKey` generated column and `UQ_user_groups_default_key` unique index created by `SupportMariaDbDefaultGroupIndex1794700800000`. Since TypeORM entities do not declare that column, `src/database/schema-diff.ts` ignores statements targeting that column and index when comparing MariaDB schemas — keep both intact when reviewing a generated MariaDB draft.
- **Leave released migrations as-is**: Once a migration ships in a release, leave released migrations as-is and add a new migration file for any follow-up changes instead of editing the old one.

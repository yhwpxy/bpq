/**
 * 幂等 schema 迁移（NFR-07）。
 *
 * - `schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)` 记录已应用版本；
 * - 每个版本在独立的 `BEGIN IMMEDIATE … COMMIT` 事务中执行并写入版本行；
 * - 版本检查在写事务内二次确认，因此多个进程同时启动执行迁移也不会重复执行或互相破坏；
 * - 重复启动幂等：不报错、不重复插行、不丢数据。
 */
import { AppError, ERROR_CODES, nowIso } from '../shared/index.mjs';
import {
  CREATE_MIGRATIONS_TABLE_SQL, MIGRATION_V1_STATEMENTS, MIGRATIONS,
  REQUIRED_AUDIT_INDEXES, REQUIRED_AUDIT_TRIGGERS, REQUIRED_TABLES, SCHEMA_VERSION,
} from './schema.mjs';
import { INDEXES_AND_TRIGGERS } from './schema-indexes.mjs';
import { withBusyRetry, withWriteTransaction } from './tx.mjs';
import { all, get } from './sql.mjs';

export { SCHEMA_VERSION };

/** 已应用的最高迁移版本（空库 / 无迁移表返回 0）。 */
export function getSchemaVersion(db) {
  if (!db) return 0;
  try {
    const table = get(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'");
    if (!table) return 0;
    const row = get(db, 'SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations');
    const version = Number(row?.version ?? 0);
    return Number.isInteger(version) && version > 0 ? version : 0;
  } catch {
    return 0;
  }
}

/** 已应用的迁移记录列表（按版本升序）。 */
export function listAppliedMigrations(db) {
  try {
    const table = get(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'");
    if (!table) return [];
    return all(db, 'SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC');
  } catch {
    return [];
  }
}

/**
 * 列出用户表（默认排除 sqlite_* 内部表与 FTS5 影子表，仅返回真实业务表/虚表）。
 */
export function listTables(db, { includeInternal = false } = {}) {
  const rows = all(
    db,
    "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  if (includeInternal) return rows.map((row) => row.name);
  return rows
    .map((row) => row.name)
    .filter((name) => !/_fts_(data|idx|content|docsize|config|stat)$/.test(name));
}

/** 缺失的契约业务表（正常应为空数组）。 */
export function findMissingTables(db, expected = REQUIRED_TABLES) {
  const existing = new Set(listTables(db, { includeInternal: true }));
  return expected.filter((name) => !existing.has(name));
}

function objectNames(db, type) {
  return new Set(all(db, 'SELECT name FROM sqlite_master WHERE type = ?', type).map((row) => row.name));
}

/** 缺失的契约对象：业务表 + 审计索引 + 审计触发器（正常应全部为空）。 */
export function findMissingSchemaObjects(db) {
  const tables = findMissingTables(db);
  const indexes = objectNames(db, 'index');
  const triggers = objectNames(db, 'trigger');
  return {
    tables,
    indexes: REQUIRED_AUDIT_INDEXES.filter((name) => !indexes.has(name)),
    triggers: REQUIRED_AUDIT_TRIGGERS.filter((name) => !triggers.has(name)),
  };
}

/** 校验 schema 是否完整；缺表/缺审计对象时抛 DB_NOT_READY（503），由 /readyz 与启动流程使用。 */
export function verifySchema(db, { expectedVersion = SCHEMA_VERSION } = {}) {
  const version = getSchemaVersion(db);
  const missing = findMissingSchemaObjects(db);
  if (version < expectedVersion || missing.tables.length || missing.indexes.length || missing.triggers.length) {
    throw new AppError(ERROR_CODES.DB_NOT_READY, '数据库未就绪：schema 迁移不完整', {
      details: {
        version, expectedVersion, missing: missing.tables,
        missingIndexes: missing.indexes, missingTriggers: missing.triggers,
      },
    });
  }
  return { version, tables: REQUIRED_TABLES.length };
}

/**
 * 执行所有尚未应用的迁移（幂等）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ now?: () => string, migrations?: typeof MIGRATIONS, verify?: boolean }} [options]
 * @returns {number} 已应用的最高版本
 */
export function migrate(db, options = {}) {
  if (!db || typeof db.exec !== 'function') throw new TypeError('migrate(db) 需要 DatabaseSync 实例');
  const migrations = Array.isArray(options.migrations) ? options.migrations : MIGRATIONS;
  const now = typeof options.now === 'function' ? options.now : () => nowIso();

  // 1) 确保迁移表存在（并发启动下由 busy_timeout + BUSY 重试兜底）。
  withBusyRetry(() => db.exec(CREATE_MIGRATIONS_TABLE_SQL));

  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (const migration of ordered) {
    if (!Number.isInteger(migration.version) || migration.version < 1) {
      throw new Error(`非法迁移版本：${String(migration.version)}`);
    }
    // 2) 无锁快速路径：已应用则跳过（不产生写事务）。
    const applied = get(db, 'SELECT version FROM schema_migrations WHERE version = ?', migration.version);
    if (applied) continue;

    withWriteTransaction(db, (conn) => {
      // 3) 写事务内二次确认（另一个进程可能刚刚完成同一版本）。
      const again = get(conn, 'SELECT version FROM schema_migrations WHERE version = ?', migration.version);
      if (again) return;
      if (Array.isArray(migration.statements)) {
        for (const statement of migration.statements) conn.exec(statement);
      } else if (typeof migration.up === 'function') {
        migration.up(conn);
      } else {
        throw new Error(`迁移 v${migration.version} 既没有 statements 也没有 up()`);
      }
      conn.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.version, String(migration.name ?? `migration_${migration.version}`), now());
    });
  }

  // 4) 兜底修复：若版本 1 已被外部精简实现占用但业务表/索引/触发器不完整（多个模块共用同一 DB_PATH 时），
  //    用幂等 DDL（IF NOT EXISTS）补齐契约对象，不新增迁移行。
  const missingBefore = findMissingSchemaObjects(db);
  if (missingBefore.tables.length || missingBefore.indexes.length || missingBefore.triggers.length) {
    withWriteTransaction(db, (conn) => {
      const missing = findMissingSchemaObjects(conn);
      if (!missing.tables.length && !missing.indexes.length && !missing.triggers.length) return;
      const statements = missing.tables.length > 0 ? MIGRATION_V1_STATEMENTS : INDEXES_AND_TRIGGERS;
      for (const statement of statements) conn.exec(statement);
    });
  }

  if (options.verify !== false) verifySchema(db, { expectedVersion: ordered.length ? ordered[ordered.length - 1].version : 0 });
  return getSchemaVersion(db);
}

export const applyMigrations = migrate;
export const runMigrations = migrate;

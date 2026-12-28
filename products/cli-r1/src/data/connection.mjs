/**
 * SQLite 连接生命周期（NFR-07 / FR-16）。
 *
 * `openDatabase(config)`：
 *   解析 `DB_PATH`（尊重 `loadConfig(process.env)`，也接受路径字符串或 `{ dbPath }`）→ 确保目录存在 →
 *   打开 node:sqlite DatabaseSync → `busy_timeout` / `journal_mode=WAL` / `foreign_keys=ON` / `synchronous=NORMAL` →
 *   执行幂等迁移并校验 15 张业务表齐全。
 * `closeDatabase(db)`：尽力 WAL checkpoint 后关闭，可重复调用。
 * `checkReady(db)`：`/readyz` 使用的就绪检查（`SELECT 1` + 迁移版本）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppError, ERROR_CODES, loadConfig } from '../shared/index.mjs';
import { SCHEMA_VERSION, findMissingTables, getSchemaVersion, migrate } from './migrate.mjs';
import { withBusyRetry } from './tx.mjs';

const META = new WeakMap();

const JOURNAL_MODES = new Map(['WAL', 'DELETE', 'TRUNCATE', 'PERSIST', 'MEMORY', 'OFF'].map((v) => [v, v]));
const SYNC_MODES = new Map(['OFF', 'NORMAL', 'FULL', 'EXTRA'].map((v) => [v, v]));
const DEFAULT_PRAGMAS = Object.freeze({
  journalMode: 'WAL',
  foreignKeys: true,
  busyTimeoutMs: 5000,
  synchronous: 'NORMAL',
});

/** 将 openDatabase 的入参归一化为绝对路径（特殊值 ':memory:' 原样保留）。 */
export function resolveDbPath(input) {
  if (input === undefined || input === null) return loadConfig(process.env).dbPath;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) throw new Error('DB_PATH 不能为空');
    return trimmed === ':memory:' ? trimmed : path.resolve(trimmed);
  }
  if (typeof input === 'object') {
    const raw = input.dbPath ?? input.db_path ?? input.path ?? input.DB_PATH ?? input.ENV?.DB_PATH;
    if (typeof raw === 'string' && raw.trim()) {
      const trimmed = raw.trim();
      return trimmed === ':memory:' ? trimmed : path.resolve(trimmed);
    }
    if (input.env && typeof input.env === 'object') return loadConfig(input.env).dbPath;
  }
  throw new TypeError('openDatabase(config) 需要 loadConfig() 结果、DB_PATH 路径字符串或 { dbPath }');
}

function configureConnection(db, overrides = {}) {
  const pragmas = { ...DEFAULT_PRAGMAS, ...(overrides.pragmas ?? {}) };
  const busyTimeoutMs = Math.max(0, Math.min(60000, Math.trunc(Number(pragmas.busyTimeoutMs) || 0)));
  db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
  const journalMode = JOURNAL_MODES.get(String(pragmas.journalMode ?? '').toUpperCase());
  if (!journalMode) throw new Error(`不支持的 journal_mode：${String(pragmas.journalMode)}`);
  const journalRow = db.prepare(`PRAGMA journal_mode = ${journalMode}`).get();
  const actualJournal = String(journalRow?.journal_mode ?? '').toLowerCase();
  db.exec(`PRAGMA foreign_keys = ${pragmas.foreignKeys === false ? 'OFF' : 'ON'}`);
  const synchronous = SYNC_MODES.get(String(pragmas.synchronous ?? '').toUpperCase());
  if (synchronous) db.exec(`PRAGMA synchronous = ${synchronous}`);
  if (overrides.tempStoreInMemory !== false) db.exec('PRAGMA temp_store = MEMORY');
  const meta = { pragmas: { ...pragmas, journalMode: actualJournal || journalMode.toLowerCase() } };
  return meta;
}

/**
 * 打开数据库并完成 PRAGMA 配置与幂等迁移。
 * @param {object | string} [config] loadConfig() 结果 / 路径字符串 / { dbPath }
 * @param {{ pragmas?: object, sqliteOptions?: object }} [options]
 * @returns {import('node:sqlite').DatabaseSync}
 */
export function openDatabase(config, options = {}) {
  const dbPath = resolveDbPath(config);
  const inMemory = dbPath === ':memory:';
  if (!inMemory) fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  let db = null;
  try {
    // 并发启动（多个进程同时 PRAGMA journal_mode=WAL）时对 BUSY 做有限重试。
    db = withBusyRetry(() => {
      const conn = new DatabaseSync(dbPath, options.sqliteOptions ?? {});
      try {
        configureConnection(conn, options);
        return conn;
      } catch (error) {
        try { conn.close(); } catch { /* ignore */ }
        throw error;
      }
    }, { maxAttempts: 10, baseDelayMs: 10, maxDelayMs: 200 });

    const before = getSchemaVersion(db);
    migrate(db);
    const version = getSchemaVersion(db);
    META.set(db, {
      dbPath,
      inMemory,
      migrationsBefore: before,
      migrations: version,
      openedAt: new Date().toISOString(),
    });
    return db;
  } catch (error) {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
    if (error instanceof AppError) throw error;
    throw new AppError(ERROR_CODES.DB_NOT_READY, '无法打开或迁移 SQLite 数据库', {
      details: { reason: String(error?.message ?? error).slice(0, 200) },
      cause: error,
    });
  }
}

/** 关闭连接（可重复调用）；关闭前尽力把 WAL 合并回主库文件。 */
export function closeDatabase(db) {
  if (!db || typeof db.close !== 'function') return false;
  META.delete(db);
  try {
    if (db.isOpen === false) return false;
    try {
      if (db.isTransaction !== true) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch { /* 其他连接仍在使用时 checkpoint 可能失败，忽略 */ }
    try { db.close(); } catch (error) { if (db.isOpen !== false) throw error; }
    return true;
  } catch (error) {
    if (db.isOpen === false) return false;
    throw error;
  }
}

/** 运行数据库操作并在结束时关闭连接（脚本/测试便捷入口）。 */
export function withDatabase(config, fn, options = {}) {
  const db = openDatabase(config, options);
  try {
    return fn(db);
  } finally {
    closeDatabase(db);
  }
}

/** 返回连接元信息（路径、打开时间、迁移版本）。 */
export function getDatabaseMeta(db) {
  if (!db) return null;
  const info = META.get(db) ?? {};
  return {
    dbPath: info.dbPath ?? null,
    inMemory: info.inMemory ?? false,
    openedAt: info.openedAt ?? null,
    migrations: getSchemaVersion(db),
  };
}

/** 连接使用的数据库文件路径（未注册连接返回 null）。 */
export function getDatabasePath(db) {
  return META.get(db)?.dbPath ?? null;
}

/**
 * 就绪检查（/readyz）：`SELECT 1` 成功且迁移版本 ≥ 期望版本 → ready；否则 not_ready。
 * @returns {{ ok: boolean, status: 'ready' | 'not_ready', db: 'ok' | 'error', migrations?: number }}
 */
export function checkReady(db, { expectedVersion = SCHEMA_VERSION } = {}) {
  if (!db || typeof db.prepare !== 'function' || db.isOpen === false) {
    return { ok: false, status: 'not_ready', db: 'error' };
  }
  try {
    db.prepare('SELECT 1 AS ok').get();
    const version = getSchemaVersion(db);
    if (version >= expectedVersion && version >= 1) {
      const missing = findMissingTables(db);
      if (missing.length === 0) return { ok: true, status: 'ready', db: 'ok', migrations: version };
      return { ok: false, status: 'not_ready', db: 'error', migrations: version, missing };
    }
    return { ok: false, status: 'not_ready', db: 'error', migrations: version };
  } catch {
    return { ok: false, status: 'not_ready', db: 'error' };
  }
}

// src/shared/db.mjs
// SQLite 连接与幂等迁移（NFR-07）。使用 Node.js 24 内置 node:sqlite。
// DB_PATH 环境变量指定数据库文件路径；启动时执行幂等 schema 迁移。

import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_VERSION, MIGRATIONS } from './schema.mjs';

/** 打开（必要时创建）SQLite 数据库并执行幂等迁移。 */
export function openDb(dbPath) {
  const path = dbPath ?? process.env.DB_PATH ?? ':memory:';
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

/** 幂等迁移：按 schema_version 增量执行。 */
export function migrate(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version LIMIT 1').get();
  let current = row ? row.version : 0;
  if (row == null) {
    db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
    current = 0;
  }
  for (let v = current + 1; v <= SCHEMA_VERSION; v++) {
    const stmts = MIGRATIONS[v];
    if (!stmts || stmts.length === 0) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const sql of stmts) db.exec(sql);
      db.prepare('UPDATE schema_version SET version = ?').run(v);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

/** 在单个写事务内执行 fn(db)，提交或回滚（NFR-03）。 */
export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

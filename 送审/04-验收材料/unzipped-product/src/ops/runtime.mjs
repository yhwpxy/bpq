// src/ops/runtime.mjs
// P2.T14 — 运行时上下文：DB 打开/幂等迁移、就绪探测（FR-16 / NFR-07）。
// 复用 src/shared/db.mjs 的 openDb（含幂等迁移），服务重启后从 DB_PATH 恢复全部业务状态。

import { openDb } from '../shared/db.mjs';
import { SCHEMA_VERSION } from '../shared/schema.mjs';

export class Runtime {
  /**
   * @param {{dbPath?:string}} opts
   */
  constructor({ dbPath } = {}) {
    this.dbPath = dbPath ?? process.env.DB_PATH ?? ':memory:';
    this.startedAt = Date.now();
    this.db = null;
    this.ready = false;
    this.lastError = null;
  }

  /** 打开 SQLite 并执行幂等迁移（openDb 内部调用 migrate）。 */
  start() {
    this.db = openDb(this.dbPath);
    this.ready = true;
    this.lastError = null;
    return this;
  }

  /** 就绪探测：校验数据库连接可用、迁移已到位。 */
  probe() {
    if (!this.db) {
      this.ready = false;
      return { ok: false, ready: false, error: '数据库未初始化' };
    }
    try {
      // 真实往返：确认连接可读且 schema_version 存在（迁移完成的证据）。
      const row = this.db.prepare('SELECT version FROM schema_version ORDER BY version DESC LIMIT 1').get();
      this.db.prepare('SELECT 1').get();
      this.ready = true;
      this.lastError = null;
      return {
        ok: true,
        ready: true,
        version: row ? Number(row.version) : null,
        expectedVersion: SCHEMA_VERSION,
        uptimeMs: Date.now() - this.startedAt,
      };
    } catch (e) {
      this.ready = false;
      this.lastError = String(e?.message ?? e);
      return { ok: false, ready: false, error: this.lastError };
    }
  }

  /** 关闭数据库句柄（优雅退出）。 */
  close() {
    if (this.db) {
      try {
        this.db.close();
      } catch {
        /* 忽略关闭异常 */
      }
    }
    this.db = null;
    this.ready = false;
  }
}

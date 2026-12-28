// src/data/admin.mjs
// 数据模型与持久化：运营治理（FR-11/12）。
// 商品审核、违规下架（记录操作人/原因/前后状态）；运营看板基于 SQLite 聚合查询。
// fileScope: src/data/**

import { PRODUCT_STATUS, ORDER_STATUS, COMPLAINT_STATUS } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { appendAudit } from '../shared/audit.mjs';
import { withTransaction } from '../shared/db.mjs';

/** 审核待发布商品：approve=true 上架（published），否则退回（removed）。记录操作人与原因。 */
export function reviewProduct(db, productId, { approve, reason = '', actorId }) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND, '商品不存在');
  const to = approve ? PRODUCT_STATUS.PUBLISHED : PRODUCT_STATUS.REMOVED;
  withTransaction(db, () => {
    db.prepare('UPDATE products SET status = ? WHERE id = ?').run(to, productId);
    if (approve) {
      db.prepare('UPDATE products SET published_at = ? WHERE id = ?').run(Date.now(), productId);
    }
    appendAudit(db, {
      actorId, objectType: 'product', objectId: String(productId),
      beforeState: row.status, afterState: to, reason: reason || (approve ? '审核通过' : '审核退回'),
    });
  });
  return to;
}

/** 违规下架商品（FR-11）。记录操作人与原因。 */
export function offShelfProduct(db, productId, { reason = '违规下架', actorId }) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND, '商品不存在');
  withTransaction(db, () => {
    db.prepare('UPDATE products SET status = ? WHERE id = ?').run(PRODUCT_STATUS.OFF_SHELF, productId);
    appendAudit(db, {
      actorId, objectType: 'product', objectId: String(productId),
      beforeState: row.status, afterState: PRODUCT_STATUS.OFF_SHELF, reason,
    });
  });
  return PRODUCT_STATUS.OFF_SHELF;
}

/** 卖家主动删除/下架商品。 */
export function removeProduct(db, productId, actorId) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND, '商品不存在');
  db.prepare('UPDATE products SET status = ? WHERE id = ?').run(PRODUCT_STATUS.REMOVED, productId);
  appendAudit(db, {
    actorId, objectType: 'product', objectId: String(productId),
    beforeState: row.status, afterState: PRODUCT_STATUS.REMOVED, reason: '卖家删除',
  });
  return PRODUCT_STATUS.REMOVED;
}

/**
 * 运营看板（FR-12）：成交量、活跃用户数、成交额 GMV、投诉处理时长，日维度。
 * 全部来自 SQLite 聚合查询，禁止硬编码样例数据。
 */
export function opsDashboard(db, { startMs, endMs } = {}) {
  const lo = startMs ?? 0;
  const hi = endMs ?? Date.now();

  const volume = db.prepare(
    `SELECT COUNT(*) AS c FROM orders
     WHERE status IN (?, ?) AND created_at >= ? AND created_at <= ?`
  ).get(ORDER_STATUS.PAID, ORDER_STATUS.COMPLETED, lo, hi).c;

  const activeUsers = db.prepare(
    `SELECT COUNT(DISTINCT buyer_id) AS c FROM orders WHERE created_at >= ? AND created_at <= ?`
  ).get(lo, hi).c;

  const gmv = db.prepare(
    `SELECT COALESCE(SUM(total_cents), 0) AS s FROM orders
     WHERE status IN (?, ?) AND created_at >= ? AND created_at <= ?`
  ).get(ORDER_STATUS.PAID, ORDER_STATUS.COMPLETED, lo, hi).s;

  const complaintAvgMs = db.prepare(
    `SELECT AVG(resolved_ms) AS avg_ms FROM (
       SELECT (updated_at - created_at) AS resolved_ms
       FROM complaints WHERE status = ? AND created_at >= ? AND created_at <= ?
     )`
  ).get(COMPLAINT_STATUS.RESOLVED, lo, hi).avg_ms;

  return {
    startMs: lo,
    endMs: hi,
    volume: Number(volume),
    activeUsers: Number(activeUsers),
    gmvCents: Number(gmv),
    complaintAvgMs: complaintAvgMs == null ? null : Number(complaintAvgMs),
  };
}

/** 日维度报表（FR-12）：按自然日分组聚合，供看板与报表导出。 */
export function dailyReport(db, { days = 30 } = {}) {
  const since = Date.now() - days * 24 * 60 * 60 * 1000;
  return db.prepare(
    `SELECT date(created_at / 1000, 'unixepoch') AS day,
            COUNT(*) AS volume,
            COUNT(DISTINCT buyer_id) AS active_users,
            COALESCE(SUM(total_cents), 0) AS gmv_cents
     FROM orders
     WHERE status IN (?, ?) AND created_at >= ?
     GROUP BY day ORDER BY day ASC`
  ).all(ORDER_STATUS.PAID, ORDER_STATUS.COMPLETED, since).map((r) => ({
    day: r.day,
    volume: Number(r.volume),
    activeUsers: Number(r.active_users),
    gmvCents: Number(r.gmv_cents),
  }));
}

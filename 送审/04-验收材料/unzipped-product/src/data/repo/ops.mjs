// src/data/repo/ops.mjs
// 运营治理持久化仓储：商品审核/下架、日维度看板与审计检索（FR-11 / FR-12 / FR-14）。
// 统计必须来自 SQLite 聚合查询，不得使用硬编码样例数据。

import { DomainError, ErrorCode } from '../../shared/error-code.mjs';
import { PRODUCT_STATUS, ORDER_STATUS, COMPLAINT_STATUS } from '../../shared/constants.mjs';
import { appendAudit, listAuditByOrder } from '../../shared/audit.mjs';
import { updateProductStatus } from './catalog.mjs';

/** 审核通过待发布商品（FR-11）。 */
export function approveProduct(db, productId, { actorId, reason } = {}) {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!product) throw new DomainError(ErrorCode.NOT_FOUND, '商品不存在');
  return updateProductStatus(db, productId, PRODUCT_STATUS.PUBLISHED, {
    actorId, reason: reason ?? 'admin_approve',
  });
}

/** 下架违规商品（FR-11），记录操作原因与操作人。 */
export function offShelfProduct(db, productId, { actorId, reason } = {}) {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!product) throw new DomainError(ErrorCode.NOT_FOUND, '商品不存在');
  return updateProductStatus(db, productId, PRODUCT_STATUS.OFF_SHELF, {
    actorId, reason: reason ?? 'admin_off_shelf',
  });
}

/** 待审核商品列表。 */
export function listPendingProducts(db) {
  return db.prepare('SELECT id FROM products WHERE status = ? ORDER BY id DESC').all(PRODUCT_STATUS.PENDING).map((r) => r.id);
}

/**
 * 日维度运营看板（FR-12）：成交量、活跃用户数、GMV、投诉处理时长。
 * 全部来自 SQLite 聚合查询。
 */
export function opsDashboard(db, { fromTs, toTs } = {}) {
  const from = fromTs ?? 0;
  const to = toTs ?? Date.now();

  const gmvRow = db.prepare(
    `SELECT COALESCE(SUM(total_cents), 0) AS gmv_cents, COUNT(*) AS order_count
     FROM orders WHERE status IN (?, ?, ?) AND created_at >= ? AND created_at <= ?`
  ).get(ORDER_STATUS.PAID, ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.COMPLETED, from, to);

  const activeUsersRow = db.prepare(
    `SELECT COUNT(DISTINCT buyer_id) AS active_users FROM orders WHERE created_at >= ? AND created_at <= ?`
  ).get(from, to);

  const complaintRow = db.prepare(
    `SELECT COALESCE(AVG(updated_at - created_at), 0) AS avg_handle_ms, COUNT(*) AS complaint_count
     FROM complaints WHERE created_at >= ? AND created_at <= ?`
  ).get(from, to);

  return {
    gmvCents: Number(gmvRow.gmv_cents),
    orderCount: Number(gmvRow.order_count),
    activeUsers: Number(activeUsersRow.active_users),
    complaintAvgHandleMs: Number(complaintRow.avg_handle_ms),
    complaintCount: Number(complaintRow.complaint_count),
  };
}

/** 按日聚合看板（日维度，用于报表导出）。 */
export function dailyDashboard(db, { fromTs, toTs } = {}) {
  const from = fromTs ?? 0;
  const to = toTs ?? Date.now();
  const rows = db.prepare(
    `SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS day,
            COUNT(*) AS order_count,
            COALESCE(SUM(CASE WHEN status IN (?,?,?) THEN total_cents ELSE 0 END), 0) AS gmv_cents,
            COUNT(DISTINCT buyer_id) AS active_users
     FROM orders WHERE created_at >= ? AND created_at <= ?
     GROUP BY day ORDER BY day ASC`
  ).all(ORDER_STATUS.PAID, ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.COMPLETED, from, to);
  return rows.map((r) => ({
    day: r.day,
    orderCount: Number(r.order_count),
    gmvCents: Number(r.gmv_cents),
    activeUsers: Number(r.active_users),
  }));
}

/** 追加审计（FR-14 只允许追加），返回审计记录 id。 */
export function writeAudit(db, entry) {
  return appendAudit(db, entry);
}

/** 按订单号检索审计（FR-14）。 */
export function listAudit(db, orderNo) {
  return listAuditByOrder(db, orderNo);
}

/** 统计待处理投诉（用于运营告警）。 */
export function countOpenComplaints(db) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM complaints WHERE status IN (?, ?)').get(COMPLAINT_STATUS.OPEN, COMPLAINT_STATUS.PROCESSING);
  return Number(row.n);
}

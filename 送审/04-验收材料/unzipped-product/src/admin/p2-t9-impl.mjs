// src/admin/p2-t9-impl.mjs
// P2.T9 — 运营后台与内容治理模块（FR-11, FR-12，第 3 波）
//
// 领域术语（工程宪法统一术语表）：
// - EnrollmentTicket：鉴权上下文来源（本模块通过 actor.id + actor.role 取得，不新建立密码体系）。
// - JournalEntry：审计日志条目——不可变、只追加，严格记录操作人、对象、前后状态与时间。
// - ReworkLoop：有界返工——审计写入失败即抛错回滚，不做无限重试；非法状态迁移返回错误码阻断。
// - TwinGraph：规格与可执行图同步——verifyContract() 提供运行时自检。
//
// 职责：
//   1) 商品审核（approve/reject）、违规下架（记录操作人/原因/前后状态）—— FR-11。
//   2) 运营看板（成交量/活跃用户数/GMV/投诉处理时长）与日维度报表导出（CSV）—— FR-12。
//   3) 全部统计来自 SQLite 聚合查询，金额一律整数分（NFR-02），禁止硬编码样例。
//   4) 运营接口按角色鉴权：学生越权访问返回 403 并记入审计（FR-13）。
//
// 复用共享契约（src/shared/**），不重复造轮子：
//   - src/shared/constants.mjs   PRODUCT_STATUS / ORDER_STATUS / COMPLAINT_STATUS / ROLES / ERROR_CODES
//   - src/shared/db.mjs          withTransaction（写事务）
//   - src/shared/audit.mjs       appendAudit（只追加审计）
//   - src/shared/errors.mjs      AppError / forbidden / notFound
//
// fileScope: src/admin/**

import {
  PRODUCT_STATUS,
  ORDER_STATUS,
  COMPLAINT_STATUS,
  ROLES,
  ERROR_CODES,
} from '../shared/constants.mjs';
import { AppError, forbidden, notFound } from '../shared/errors.mjs';
import { appendAudit } from '../shared/audit.mjs';
import { withTransaction } from '../shared/db.mjs';

// ---------------------------------------------------------------------------
// 商品治理状态迁移白名单（FR-11）
// ---------------------------------------------------------------------------
const REVIEW_ALLOWED = Object.freeze({
  approve: [PRODUCT_STATUS.PENDING, PRODUCT_STATUS.OFF_SHELF, PRODUCT_STATUS.REMOVED],
  reject: [PRODUCT_STATUS.PENDING],
});

const OFF_SHELF_ALLOWED_FROM = Object.freeze([
  PRODUCT_STATUS.PENDING,
  PRODUCT_STATUS.PUBLISHED,
  PRODUCT_STATUS.SOLD,
]);

function invalidProductTransition(from, to) {
  return new AppError(
    ERROR_CODES.INVALID_STATE_TRANSITION,
    `非法商品状态迁移：${from} -> ${to}`
  );
}

// ---------------------------------------------------------------------------
// 审核待发布商品（FR-11）
// approve=true -> published（上架），否则 -> removed（驳回）。
// 记录操作人（actorId）、前后状态与原因（JournalEntry 语义）。
// ---------------------------------------------------------------------------
export function reviewProduct(db, productId, { approve = false, reason = '', actorId } = {}) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!row) throw notFound('商品不存在');

  const to = approve ? PRODUCT_STATUS.PUBLISHED : PRODUCT_STATUS.REMOVED;
  const from = row.status ?? PRODUCT_STATUS.PENDING;
  const allowed = approve ? REVIEW_ALLOWED.approve : REVIEW_ALLOWED.reject;
  if (!allowed.includes(from)) {
    throw invalidProductTransition(from, to);
  }

  withTransaction(db, () => {
    db.prepare('UPDATE products SET status = ? WHERE id = ?').run(to, productId);
    if (approve) {
      db.prepare('UPDATE products SET published_at = ? WHERE id = ?').run(Date.now(), productId);
    }
    appendAudit(db, {
      actorId,
      objectType: 'product',
      objectId: String(productId),
      beforeState: from,
      afterState: to,
      reason: reason || (approve ? '审核通过' : '审核驳回'),
    });
  });
  return { fromStatus: from, toStatus: to };
}

// ---------------------------------------------------------------------------
// 违规下架商品（FR-11）：必须记录操作原因与操作人。
// ---------------------------------------------------------------------------
export function offShelfProduct(db, productId, { reason = '违规下架', actorId } = {}) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!row) throw notFound('商品不存在');

  const from = row.status ?? PRODUCT_STATUS.PUBLISHED;
  if (!OFF_SHELF_ALLOWED_FROM.includes(from)) {
    throw invalidProductTransition(from, PRODUCT_STATUS.OFF_SHELF);
  }

  withTransaction(db, () => {
    db.prepare('UPDATE products SET status = ? WHERE id = ?').run(PRODUCT_STATUS.OFF_SHELF, productId);
    appendAudit(db, {
      actorId,
      objectType: 'product',
      objectId: String(productId),
      beforeState: from,
      afterState: PRODUCT_STATUS.OFF_SHELF,
      reason,
    });
  });
  return { fromStatus: from, toStatus: PRODUCT_STATUS.OFF_SHELF };
}

/** 待审核商品列表（运营后台工作台）。 */
export function listPendingProducts(db) {
  return db
    .prepare(
      `SELECT id, seller_id, title, price_cents, status, created_at
       FROM products WHERE status = ? ORDER BY created_at ASC`
    )
    .all(PRODUCT_STATUS.PENDING);
}

/** 已下架商品列表（运营后台治理台）。 */
export function listOffShelfProducts(db) {
  return db
    .prepare(
      `SELECT id, seller_id, title, price_cents, status, created_at
       FROM products WHERE status = ? ORDER BY created_at DESC`
    )
    .all(PRODUCT_STATUS.OFF_SHELF);
}

/** 商品治理审计（FR-11）：按商品查询审核/下架记录，返回 camelCase 便于前端。 */
export function listProductAudit(db, productId) {
  return db
    .prepare(
      `SELECT id, actor_id, object_type, object_id, before_state, after_state, reason, created_at
       FROM audit_logs
       WHERE object_type = 'product' AND object_id = ?
       ORDER BY id ASC`
    )
    .all(String(productId))
    .map((r) => ({
      id: r.id,
      actorId: r.actor_id,
      objectType: r.object_type,
      objectId: r.object_id,
      beforeState: r.before_state,
      afterState: r.after_state,
      reason: r.reason,
      createdAt: r.created_at,
    }));
}

// ---------------------------------------------------------------------------
// 运营数据看板（FR-12）：成交量、活跃用户数、成交额（GMV）、投诉处理时长。
// 全部来自 SQLite 聚合查询，禁止硬编码样例数据。
// ---------------------------------------------------------------------------
export function opsDashboard(db, { startMs = 0, endMs = Date.now() } = {}) {
  const lo = startMs ?? 0;
  const hi = endMs ?? Date.now();

  const volume = db
    .prepare(
      `SELECT COUNT(*) AS c FROM orders
       WHERE status IN (?, ?) AND created_at >= ? AND created_at <= ?`
    )
    .get(ORDER_STATUS.PAID, ORDER_STATUS.COMPLETED, lo, hi).c;

  const activeUsers = db
    .prepare(
      `SELECT COUNT(DISTINCT buyer_id) AS c FROM orders
       WHERE created_at >= ? AND created_at <= ?`
    )
    .get(lo, hi).c;

  const gmv = db
    .prepare(
      `SELECT COALESCE(SUM(total_cents), 0) AS s FROM orders
       WHERE status IN (?, ?) AND created_at >= ? AND created_at <= ?`
    )
    .get(ORDER_STATUS.PAID, ORDER_STATUS.COMPLETED, lo, hi).s;

  const complaintAvgMs = db
    .prepare(
      `SELECT AVG(updated_at - created_at) AS avg_ms FROM complaints
       WHERE status = ? AND created_at >= ? AND created_at <= ?`
    )
    .get(COMPLAINT_STATUS.RESOLVED, lo, hi).avg_ms;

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
  return db
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch') AS day,
              COUNT(*) AS volume,
              COUNT(DISTINCT buyer_id) AS active_users,
              COALESCE(SUM(total_cents), 0) AS gmv_cents
       FROM orders
       WHERE status IN (?, ?) AND created_at >= ?
       GROUP BY day ORDER BY day ASC`
    )
    .all(ORDER_STATUS.PAID, ORDER_STATUS.COMPLETED, since)
    .map((r) => ({
      day: r.day,
      volume: Number(r.volume),
      activeUsers: Number(r.active_users),
      gmvCents: Number(r.gmv_cents),
    }));
}

/** 报表导出 CSV（FR-12）：整数分金额，供运营后台下载。 */
export function exportReportCSV(db, { days = 30 } = {}) {
  const rows = dailyReport(db, { days });
  const header = '"day","volume","active_users","gmv_cents"';
  const body = rows
    .map((r) => `"${r.day}",${r.volume},${r.activeUsers},${r.gmvCents}`)
    .join('\n');
  return `${header}\n${body}\n`;
}

// ---------------------------------------------------------------------------
// AdminService：面向 HTTP 层的服务封装，内置 RBAC（FR-13）。
// 学生调用运营接口 -> 抛 403 并记入审计（object_type = admin.<action>）。
// ---------------------------------------------------------------------------
export class AdminService {
  constructor({ db }) {
    if (!db || typeof db.prepare !== 'function') {
      throw new TypeError('AdminService 需要 node:sqlite DatabaseSync 实例');
    }
    this.db = db;
  }

  /** 鉴权：非 admin 一律 403 并记审计（FR-13）。 */
  _requireAdmin(actor, action, objectId) {
    if (actor && actor.role === ROLES.ADMIN) return actor;
    const err = forbidden('越权访问被拒绝：需要运营管理员角色');
    if (actor && actor.id != null) {
      appendAudit(this.db, {
        actorId: actor.id,
        objectType: `admin.${action}`,
        objectId: String(objectId ?? 'unknown'),
        reason: `越权访问被拒绝（角色 ${actor.role}）`,
      });
    }
    throw err;
  }

  reviewProduct(actor, productId, { approve = false, reason = '' } = {}) {
    this._requireAdmin(actor, 'product.review', productId);
    return reviewProduct(this.db, productId, { approve, reason, actorId: actor.id });
  }

  offShelfProduct(actor, productId, { reason = '违规下架' } = {}) {
    this._requireAdmin(actor, 'product.offShelf', productId);
    return offShelfProduct(this.db, productId, { reason, actorId: actor.id });
  }

  listPendingProducts(actor) {
    this._requireAdmin(actor, 'dashboard', null);
    return listPendingProducts(this.db);
  }

  listOffShelfProducts(actor) {
    this._requireAdmin(actor, 'dashboard', null);
    return listOffShelfProducts(this.db);
  }

  dashboard(actor, opts = {}) {
    this._requireAdmin(actor, 'dashboard', null);
    return opsDashboard(this.db, opts);
  }

  dailyReport(actor, opts = {}) {
    this._requireAdmin(actor, 'report', null);
    return dailyReport(this.db, opts);
  }

  exportReportCSV(actor, opts = {}) {
    this._requireAdmin(actor, 'report', null);
    return exportReportCSV(this.db, opts);
  }

  listProductAudit(actor, productId) {
    this._requireAdmin(actor, 'product.review', productId);
    return listProductAudit(this.db, productId);
  }
}

// ---------------------------------------------------------------------------
// TwinGraph 运行时契约自检（纯静态检查，不依赖数据库实例）。
// ---------------------------------------------------------------------------
export function verifyContract() {
  const checks = [
    ['产品状态枚举完整', Object.values(PRODUCT_STATUS).length === 5],
    ['角色枚举', ROLES.ADMIN === 'admin' && ROLES.STUDENT === 'student'],
    ['投诉状态含 resolved', COMPLAINT_STATUS.RESOLVED === 'resolved'],
    ['金额错误码存在', typeof ERROR_CODES.FORBIDDEN === 'string'],
    ['订单状态含 paid/completed', ORDER_STATUS.PAID === 'paid' && ORDER_STATUS.COMPLETED === 'completed'],
    ['核心函数可导出', typeof reviewProduct === 'function' && typeof opsDashboard === 'function'],
  ];
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  return failed.length === 0 ? true : failed;
}

export default AdminService;

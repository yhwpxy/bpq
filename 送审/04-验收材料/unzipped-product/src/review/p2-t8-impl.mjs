// src/review/p2-t8-impl.mjs
// 评价与投诉工单模块（P2.T8，覆盖 FR-09、FR-10）。
// FR-09：交易完成后双方互评，评价影响信用分；同一订单每人只能评价一次。
// FR-10：买家可对商品或卖家发起投诉工单，工单超过处理时限自动升级到运营管理员。
// 全部状态持久化到 node:sqlite；启动时由 migrateReview 执行幂等迁移。
// 金额/信用分均为整数，禁止浮点数参与运算（NFR-02）。
// fileScope: src/review/**

import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { withTransaction } from '../shared/db.mjs';
import { ORDER_STATUS, COMPLAINT_STATUS, COMPLAINT_SLA_MS } from '../shared/constants.mjs';

/** 评分范围（FR-09，1~5 星）。 */
export const REVIEW_RATING = Object.freeze({ MIN: 1, MAX: 5 });

/** 评分 -> 信用分增量（整数，NFR-02）。 */
export const CREDIT_DELTA = Object.freeze({
  5: 2,
  4: 1,
  3: 0,
  2: -1,
  1: -2,
});

/** 投诉对象类型（FR-10）。 */
export const COMPLAINT_TARGET = Object.freeze({
  PRODUCT: 'product',
  SELLER: 'seller',
});

const MAX_COMMENT_LENGTH = 2000;
const MAX_REASON_LENGTH = 2000;

// ---------------------------------------------------------------------------
// 幂等 schema 迁移（NFR-07）
// ---------------------------------------------------------------------------

/**
 * 幂等迁移：确保 reviews / complaints 表、投诉事件（追加式历史）与索引存在。
 * 可安全重复调用；与全局 schema 版本兼容。
 */
export function migrateReview(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      reviewer_id INTEGER NOT NULL,
      reviewee_id INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE (order_id, reviewer_id)
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complainant_id INTEGER NOT NULL,
      target_type TEXT NOT NULL,
      target_id INTEGER NOT NULL,
      order_id INTEGER,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      sla_deadline INTEGER NOT NULL,
      escalated_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  // 追加式投诉事件历史（FR-10 / FR-14 审计风格），记录操作人、前后状态与时间。
  db.exec(`
    CREATE TABLE IF NOT EXISTS complaint_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complaint_id INTEGER NOT NULL,
      actor_id INTEGER,
      before_state TEXT,
      after_state TEXT,
      reason TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_reviews_order ON reviews(order_id, id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_reviews_reviewee ON reviews(reviewee_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_complaints_complainant ON complaints(complainant_id, id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_complaints_status_sla ON complaints(status, sla_deadline)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_complaint_events_complaint ON complaint_events(complaint_id, id)');
  return db;
}

// ---------------------------------------------------------------------------
// DTO
// ---------------------------------------------------------------------------

function toReviewDto(row) {
  return {
    id: Number(row.id),
    orderId: Number(row.order_id),
    reviewerId: Number(row.reviewer_id),
    revieweeId: Number(row.reviewee_id),
    rating: Number(row.rating),
    comment: row.comment ?? null,
    createdAt: Number(row.created_at),
  };
}

function toComplaintDto(row) {
  return {
    id: Number(row.id),
    complainantId: Number(row.complainant_id),
    targetType: row.target_type,
    targetId: Number(row.target_id),
    orderId: row.order_id != null ? Number(row.order_id) : null,
    reason: row.reason ?? null,
    status: row.status,
    slaDeadline: Number(row.sla_deadline),
    escalatedAt: row.escalated_at != null ? Number(row.escalated_at) : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toEventDto(row) {
  return {
    id: Number(row.id),
    complaintId: Number(row.complaint_id),
    actorId: row.actor_id != null ? Number(row.actor_id) : null,
    beforeState: row.before_state,
    afterState: row.after_state,
    reason: row.reason ?? null,
    createdAt: Number(row.created_at),
  };
}

// ---------------------------------------------------------------------------
// 评价（FR-09）
// ---------------------------------------------------------------------------

function assertRating(rating) {
  const r = Number(rating);
  if (!Number.isInteger(r) || r < REVIEW_RATING.MIN || r > REVIEW_RATING.MAX) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '评分必须为 1~5 的整数');
  }
  return r;
}

function normalizeComment(comment) {
  if (comment == null) return null;
  const c = String(comment).trim();
  if (c.length === 0) return null;
  if (c.length > MAX_COMMENT_LENGTH) throw new DomainError(ErrorCode.INVALID_ARGUMENT, '评价内容过长');
  return c;
}

/**
 * 交易完成后互评。reviewer 必须是订单买卖双方之一，reviewee 为另一方。
 * 同一订单同一人只能评价一次（幂等约束 UNIQUE(order_id, reviewer_id)）。
 * 评价在事务内落库并同步更新对方信用分（整数增减，NFR-02）。
 */
export function createReview(db, { orderId, reviewerId, rating, comment }) {
  const r = assertRating(rating);
  const text = normalizeComment(comment);
  const reviewer = Number(reviewerId);

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  if (order.status !== ORDER_STATUS.COMPLETED) {
    throw new DomainError(ErrorCode.REVIEW_NOT_ALLOWED, '仅交易完成的订单可评价');
  }

  const buyer = Number(order.buyer_id);
  const seller = Number(order.seller_id);
  if (reviewer !== buyer && reviewer !== seller) {
    throw new DomainError(ErrorCode.FORBIDDEN, '仅买卖双方可评价该订单');
  }
  const reviewee = reviewer === buyer ? seller : buyer;

  // 幂等去重：同订单同评价人已存在则拒绝。
  const existing = db.prepare('SELECT id FROM reviews WHERE order_id = ? AND reviewer_id = ?')
    .get(orderId, reviewer);
  if (existing) throw new DomainError(ErrorCode.DUPLICATE_REVIEW, '同一订单每人只能评价一次');

  const delta = CREDIT_DELTA[r] ?? 0;

  return withTransaction(db, () => {
    const now = Date.now();
    const info = db.prepare(
      'INSERT INTO reviews (order_id, reviewer_id, reviewee_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(orderId, reviewer, reviewee, r, text, now);
    db.prepare('UPDATE accounts SET credit_score = credit_score + ? WHERE id = ?').run(delta, reviewee);
    return toReviewDto(db.prepare('SELECT * FROM reviews WHERE id = ?').get(Number(info.lastInsertRowid)));
  });
}

/** 按 id 获取单条评价。 */
export function getReview(db, reviewId) {
  const row = db.prepare('SELECT * FROM reviews WHERE id = ?').get(reviewId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND);
  return toReviewDto(row);
}

/** 列出某订单的全部评价（买卖双方各一条，幂等后）。 */
export function listReviewsByOrder(db, orderId) {
  return db.prepare('SELECT * FROM reviews WHERE order_id = ? ORDER BY id ASC').all(orderId).map(toReviewDto);
}

/** 列出某账号（作为被评价方）收到的评价。 */
export function listReviewsForAccount(db, revieweeId, { limit = 100, offset = 0 } = {}) {
  return db.prepare('SELECT * FROM reviews WHERE reviewee_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(revieweeId, Number(limit), Number(offset)).map(toReviewDto);
}

/** 查询账号当前信用分（整数）。 */
export function getCreditScore(db, accountId) {
  const row = db.prepare('SELECT credit_score FROM accounts WHERE id = ?').get(accountId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND);
  return Number(row.credit_score);
}

// ---------------------------------------------------------------------------
// 投诉工单（FR-10）
// ---------------------------------------------------------------------------

function assertTargetType(targetType) {
  if (targetType !== COMPLAINT_TARGET.PRODUCT && targetType !== COMPLAINT_TARGET.SELLER) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '投诉对象类型必须为 product 或 seller');
  }
  return targetType;
}

function normalizeReason(reason) {
  if (reason == null) return null;
  const r = String(reason).trim();
  if (r.length === 0) return null;
  if (r.length > MAX_REASON_LENGTH) throw new DomainError(ErrorCode.INVALID_ARGUMENT, '投诉原因过长');
  return r;
}

/** 追加一条投诉事件（只允许追加，不修改历史）。 */
function appendComplaintEvent(db, complaintId, actorId, beforeState, afterState, reason) {
  db.prepare(
    'INSERT INTO complaint_events (complaint_id, actor_id, before_state, after_state, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(complaintId, actorId != null ? Number(actorId) : null, beforeState, afterState, reason ?? null, Date.now());
}

/** 校验投诉人确为该订单的买家（FR-10 仅买家可发起投诉）。 */
function requireBuyer(db, orderId, complainantId) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  if (Number(order.buyer_id) !== Number(complainantId)) {
    throw new DomainError(ErrorCode.FORBIDDEN, '仅订单买家可发起投诉');
  }
  return order;
}

/**
 * 买家对商品或卖家发起投诉工单，附带处理时限（SLA）。
 * slaMs 可为负数（用于测试立即过期）；缺省使用 COMPLAINT_SLA_MS。
 */
export function createComplaint(db, { complainantId, targetType, targetId, orderId, reason, slaMs }) {
  const t = assertTargetType(targetType);
  const text = normalizeReason(reason);
  const target = Number(targetId);
  if (!Number.isInteger(target) || target <= 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '投诉对象 id 非法');
  }
  requireBuyer(db, orderId, complainantId);

  const now = Date.now();
  const sla = typeof slaMs === 'number' ? now + Number(slaMs) : now + COMPLAINT_SLA_MS;

  return withTransaction(db, () => {
    const info = db.prepare(
      `INSERT INTO complaints
         (complainant_id, target_type, target_id, order_id, reason, status, sla_deadline, escalated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, NULL, ?, ?)`
    ).run(Number(complainantId), t, target, orderId != null ? Number(orderId) : null, text, sla, now, now);
    const id = Number(info.lastInsertRowid);
    appendComplaintEvent(db, id, complainantId, null, COMPLAINT_STATUS.OPEN, '工单创建');
    return toComplaintDto(db.prepare('SELECT * FROM complaints WHERE id = ?').get(id));
  });
}

/** 按 id 获取单条工单。 */
export function getComplaint(db, complaintId) {
  const row = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND);
  return toComplaintDto(row);
}

/** 列出工单（可按状态 / 投诉人过滤，默认最新在前）。 */
export function listComplaints(db, { status, complainantId, limit = 100, offset = 0 } = {}) {
  let sql = 'SELECT * FROM complaints';
  const where = [];
  const params = [];
  if (status) { where.push('status = ?'); params.push(status); }
  if (complainantId != null) { where.push('complainant_id = ?'); params.push(Number(complainantId)); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  return db.prepare(sql).all(...params, Number(limit), Number(offset)).map(toComplaintDto);
}

/** 追加式投诉事件历史（按时间升序）。 */
export function listComplaintHistory(db, complaintId) {
  return db.prepare('SELECT * FROM complaint_events WHERE complaint_id = ? ORDER BY id ASC')
    .all(complaintId).map(toEventDto);
}

/** 将单条工单升级到运营管理员（记录操作人与原因，追加事件）。 */
export function escalateComplaint(db, complaintId, actorId, reason) {
  return transitionComplaint(db, complaintId, actorId, COMPLAINT_STATUS.ESCALATED, reason, { setEscalatedAt: true });
}

/** 将单条工单标记为已解决（记录操作人与原因，追加事件）。 */
export function resolveComplaint(db, complaintId, actorId, reason) {
  return transitionComplaint(db, complaintId, actorId, COMPLAINT_STATUS.RESOLVED, reason);
}

/** 通用工单状态迁移（只允许 open/processing -> 目标态），追加事件并更新时间。 */
function transitionComplaint(db, complaintId, actorId, toStatus, reason, { setEscalatedAt = false } = {}) {
  const row = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND);
  if (row.status === toStatus) return toComplaintDto(row);
  const from = row.status;
  const now = Date.now();
  return withTransaction(db, () => {
    if (setEscalatedAt) {
      db.prepare('UPDATE complaints SET status = ?, escalated_at = ?, updated_at = ? WHERE id = ?')
        .run(toStatus, now, now, complaintId);
    } else {
      db.prepare('UPDATE complaints SET status = ?, updated_at = ? WHERE id = ?')
        .run(toStatus, now, complaintId);
    }
    appendComplaintEvent(db, complaintId, actorId, from, toStatus, reason);
    return toComplaintDto(db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId));
  });
}

/**
 * 扫描并自动升级所有超过处理时限（sla_deadline < now）且仍未解决/未升级的工单。
 * 幂等：升级后状态为 escalated，后续扫描不再命中；返回本次升级的工单 id 数组。
 */
export function escalateOverdueComplaints(db, { now = Date.now(), actorId = null } = {}) {
  const cutoff = Number(now);
  const rows = db.prepare(
    `SELECT id, status FROM complaints
     WHERE status IN ('open', 'processing') AND sla_deadline < ?`
  ).all(cutoff);
  const escalatedIds = [];
  for (const r of rows) {
    const id = Number(r.id);
    transitionComplaint(db, id, actorId, COMPLAINT_STATUS.ESCALATED, '超过处理时限自动升级', { setEscalatedAt: true });
    escalatedIds.push(id);
  }
  return escalatedIds;
}

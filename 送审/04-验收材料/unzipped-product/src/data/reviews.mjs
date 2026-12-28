// src/data/reviews.mjs
// 数据模型与持久化：评价 / 投诉工单 / 站内消息（FR-08/09/10）。
// 评价影响信用分，同一订单每人只能评价一次（UNIQUE 约束）。
// 投诉工单超时自动升级到运营管理员。
// fileScope: src/data/**

import { ORDER_STATUS, COMPLAINT_STATUS, COMPLAINT_SLA_MS } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { appendAudit } from '../shared/audit.mjs';

// ---------------------------------------------------------------------------
// 站内消息（FR-08）：按订单隔离，不得跨订单可见
// ---------------------------------------------------------------------------

export function sendMessage(db, orderId, senderId, content) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  // 仅买卖双方可发（跨订单隔离由 order_id 字段保证）
  if (Number(order.buyer_id) !== Number(senderId) && Number(order.seller_id) !== Number(senderId)) {
    throw new DomainError(ErrorCode.FORBIDDEN, '仅买卖双方可发起订单内消息');
  }
  const info = db.prepare(
    'INSERT INTO messages (order_id, sender_id, content, created_at) VALUES (?, ?, ?, ?)'
  ).run(orderId, senderId, content, Date.now());
  return { id: Number(info.lastInsertRowid), orderId: Number(orderId), senderId: Number(senderId), content, createdAt: Date.now() };
}

export function listMessages(db, orderId) {
  return db.prepare(
    'SELECT id, order_id, sender_id, content, created_at FROM messages WHERE order_id = ? ORDER BY id ASC'
  ).all(orderId).map((r) => ({
    id: Number(r.id), orderId: Number(r.order_id), senderId: Number(r.sender_id),
    content: r.content, createdAt: Number(r.created_at),
  }));
}

// ---------------------------------------------------------------------------
// 评价（FR-09）：交易完成后双方互评，影响信用分；同一订单每人只能评价一次
// ---------------------------------------------------------------------------

const REVIEW_WEIGHT = Object.freeze({ 1: -5, 2: -2, 3: 0, 4: 1, 5: 2 });

export function createReview(db, orderId, reviewerId, { rating, comment }) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  if (order.status !== ORDER_STATUS.COMPLETED) {
    throw new DomainError(ErrorCode.REVIEW_NOT_ALLOWED, '订单完成后才可评价');
  }
  const isBuyer = Number(order.buyer_id) === Number(reviewerId);
  const isSeller = Number(order.seller_id) === Number(reviewerId);
  if (!isBuyer && !isSeller) throw new DomainError(ErrorCode.FORBIDDEN, '非订单参与方不可评价');
  const revieweeId = isBuyer ? Number(order.seller_id) : Number(order.buyer_id);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '评分必须为 1~5 整数');
  }

  try {
    const info = db.prepare(
      'INSERT INTO reviews (order_id, reviewer_id, reviewee_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(orderId, reviewerId, revieweeId, rating, comment ?? '', Date.now());

    // 信用分调整（整数分增减，NFR-02 精神：数值整型运算）
    const weight = REVIEW_WEIGHT[rating] ?? 0;
    db.prepare('UPDATE accounts SET credit_score = credit_score + ? WHERE id = ?')
      .run(weight, revieweeId);

    return { id: Number(info.lastInsertRowid), revieweeId, rating, weight };
  } catch (e) {
    // UNIQUE(order_id, reviewer_id) 冲突 -> 重复评价
    if (String(e?.message ?? '').includes('UNIQUE') || String(e?.code ?? '').includes('constraint')) {
      throw new DomainError(ErrorCode.DUPLICATE_REVIEW, '同一订单每人只能评价一次');
    }
    throw e;
  }
}

// ---------------------------------------------------------------------------
// 投诉工单（FR-10）：超时自动升级到运营管理员
// ---------------------------------------------------------------------------

export function createComplaint(db, complainantId, { targetType, targetId, orderId, reason }) {
  const slaDeadline = Date.now() + COMPLAINT_SLA_MS;
  const info = db.prepare(
    `INSERT INTO complaints
       (complainant_id, target_type, target_id, order_id, reason, status, sla_deadline, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(complainantId, targetType, targetId, orderId ?? null, reason ?? '', COMPLAINT_STATUS.OPEN, slaDeadline, Date.now(), Date.now());
  return { id: Number(info.lastInsertRowid), status: COMPLAINT_STATUS.OPEN, slaDeadline };
}

/** 检查超时工单并升级到运营管理员。返回本次升级的工单列表。 */
export function escalateExpiredComplaints(db) {
  const now = Date.now();
  const rows = db.prepare(
    'SELECT * FROM complaints WHERE status = ? AND sla_deadline <= ?'
  ).all(COMPLAINT_STATUS.OPEN, now);
  const escalated = [];
  for (const c of rows) {
    db.prepare('UPDATE complaints SET status = ?, escalated_at = ?, updated_at = ? WHERE id = ?')
      .run(COMPLAINT_STATUS.ESCALATED, now, now, c.id);
    appendAudit(db, {
      actorId: null, objectType: 'complaint', objectId: c.id, orderNo: c.order_id ? String(c.order_id) : null,
      beforeState: COMPLAINT_STATUS.OPEN, afterState: COMPLAINT_STATUS.ESCALATED, reason: '超时自动升级',
    });
    escalated.push({ id: Number(c.id), targetType: c.target_type, targetId: Number(c.target_id) });
  }
  return escalated;
}

export function getComplaint(db, id) {
  return db.prepare('SELECT * FROM complaints WHERE id = ?').get(id);
}

export function listComplaints(db, { status, limit = 100, offset = 0 } = {}) {
  let sql = 'SELECT * FROM complaints';
  const params = [];
  if (status) { sql += ' WHERE status = ?'; params.push(status); }
  sql += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  return db.prepare(sql).all(...params, Number(limit), Number(offset));
}

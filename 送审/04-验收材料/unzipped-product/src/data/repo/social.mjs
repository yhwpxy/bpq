// src/data/repo/social.mjs
// 评价 / 投诉工单 / 站内消息持久化仓储（FR-08 / FR-09 / FR-10）。
// 评价影响信用分；同一订单每人只能评价一次；消息按订单隔离。

import { withTx } from './tx.mjs';
import { DomainError, ErrorCode } from '../../shared/error-code.mjs';
import { COMPLAINT_STATUS, COMPLAINT_SLA_MS, ORDER_STATUS } from '../../shared/constants.mjs';
import { appendAudit, structuredLog } from '../../shared/audit.mjs';
import { updateCreditScore } from './account.mjs';

/**
 * 交易完成后双方互评（FR-09）：同一订单每人只能评价一次。
 * rating 1~5；评价影响信用分（好评 +1，差评 -1）。
 */
export function createReview(db, { orderId, reviewerId, revieweeId, rating, comment } = {}) {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'rating 必须为 1~5 整数');
  }
  return withTx(db, (tx) => {
    const order = tx.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND, '订单不存在');
    if (order.status !== ORDER_STATUS.COMPLETED) {
      throw new DomainError(ErrorCode.REVIEW_NOT_ALLOWED, '订单未完成，不能评价');
    }
    // 同一订单每人只能评价一次（UNIQUE 约束 + 显式检查）。
    const dup = tx.prepare('SELECT id FROM reviews WHERE order_id = ? AND reviewer_id = ?').get(orderId, reviewerId);
    if (dup) throw new DomainError(ErrorCode.DUPLICATE_REVIEW, '该订单已评价过');

    const info = tx.prepare(
      `INSERT INTO reviews (order_id, reviewer_id, reviewee_id, rating, comment, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(orderId, reviewerId, revieweeId, rating, comment ?? null, Date.now());
    const reviewId = Number(info.lastInsertRowid);

    // 影响信用分：好评 +1，差评（1~2 星）-1。
    const delta = rating >= 4 ? 1 : (rating <= 2 ? -1 : 0);
    if (delta !== 0) updateCreditScore(tx, revieweeId, delta);

    appendAudit(tx, {
      actorId: reviewerId, objectType: 'review', objectId: String(reviewId),
      orderNo: order.order_no, beforeState: null, afterState: `rating:${rating}`, reason: 'create_review',
    });
    return { reviewId, rating, comment: comment ?? null, createdAt: Date.now() };
  });
}

/** 查询订单的评价列表。 */
export function listReviewsByOrder(db, orderId) {
  return db.prepare('SELECT * FROM reviews WHERE order_id = ? ORDER BY id ASC').all(orderId);
}

/**
 * 发起投诉工单（FR-10）：目标可为商品或卖家；带 SLA 时限，超时升级。
 */
export function createComplaint(db, { complainantId, targetType, targetId, orderId, reason } = {}) {
  if (!['product', 'seller'].includes(targetType)) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'targetType 必须为 product 或 seller');
  }
  const now = Date.now();
  return withTx(db, (tx) => {
    let orderNo = null;
    if (orderId != null) {
      const ord = tx.prepare('SELECT order_no FROM orders WHERE id = ?').get(orderId);
      orderNo = ord ? ord.order_no : null;
    }
    const info = tx.prepare(
      `INSERT INTO complaints
         (complainant_id, target_type, target_id, order_id, reason, status, sla_deadline, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      complainantId, targetType, targetId, orderId ?? null, reason ?? null,
      COMPLAINT_STATUS.OPEN, now + COMPLAINT_SLA_MS, now, now
    );
    const complaintId = Number(info.lastInsertRowid);
    appendAudit(tx, {
      actorId: complainantId, objectType: 'complaint', objectId: String(complaintId),
      orderNo, beforeState: null, afterState: COMPLAINT_STATUS.OPEN, reason: 'create_complaint',
    });
    return { complaintId, status: COMPLAINT_STATUS.OPEN, slaDeadline: now + COMPLAINT_SLA_MS };
  });
}

/** 处理投诉工单（开始处理 / 解决）。 */
export function updateComplaintStatus(db, complaintId, status, { actorId, reason } = {}) {
  if (!Object.values(COMPLAINT_STATUS).includes(status)) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, `非法投诉状态：${status}`);
  }
  return withTx(db, (tx) => {
    const row = tx.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId);
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, '工单不存在');
    tx.prepare('UPDATE complaints SET status = ?, updated_at = ? WHERE id = ?').run(status, Date.now(), complaintId);
    appendAudit(tx, {
      actorId: actorId ?? null, objectType: 'complaint', objectId: String(complaintId),
      beforeState: row.status, afterState: status, reason: reason ?? 'complaint_update',
    });
    return { complaintId, status };
  });
}

/** 扫描超时工单并自动升级到运营管理员（FR-10）。返回升级工单列表。 */
export function escalateExpiredComplaints(db) {
  const now = Date.now();
  const rows = db.prepare(
    'SELECT id FROM complaints WHERE status IN (?, ?) AND sla_deadline < ?'
  ).all(COMPLAINT_STATUS.OPEN, COMPLAINT_STATUS.PROCESSING, now);
  const escalated = [];
  for (const r of rows) {
    const c = updateComplaintStatus(db, r.id, COMPLAINT_STATUS.ESCALATED, { reason: 'sla_expired_auto_escalate' });
    structuredLog({ level: 'warn', event: 'complaint.auto_escalated', data: { complaintId: r.id } });
    escalated.push(c);
  }
  return escalated;
}

/**
 * 站内消息会商（FR-08）：消息按订单隔离，不得跨订单可见。
 */
export function createMessage(db, { orderId, senderId, content } = {}) {
  if (typeof content !== 'string' || !content.trim()) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'content 不能为空');
  }
  return withTx(db, (tx) => {
    const order = tx.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND, '订单不存在');
    // 只有买卖双方可发消息（跨订单隔离由 order_id 约束保证）。
    if (senderId !== order.buyer_id && senderId !== order.seller_id) {
      throw new DomainError(ErrorCode.FORBIDDEN, '无权在该订单内发言');
    }
    const info = tx.prepare(
      `INSERT INTO messages (order_id, sender_id, content, created_at) VALUES (?, ?, ?, ?)`
    ).run(orderId, senderId, content.trim(), Date.now());
    return { messageId: Number(info.lastInsertRowid), orderId, senderId, content: content.trim(), createdAt: Date.now() };
  });
}

/** 查询订单内消息（严格按订单隔离）。 */
export function listMessagesByOrder(db, orderId) {
  return db.prepare('SELECT * FROM messages WHERE order_id = ? ORDER BY id ASC').all(orderId);
}

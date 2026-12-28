// src/data/payments.mjs
// 数据模型与持久化：支付回调幂等 / 退款与补偿队列（FR-06/07，NFR-02/03/06）。
// 回调签名校验 + 回调令牌幂等去重（持久化），退款失败进入补偿队列并告警。
// 金额一律整数分（NFR-02）；写操作在 SQLite 事务内（NFR-03）。
// fileScope: src/data/**

import crypto from 'node:crypto';
import { ORDER_STATUS, PAYMENT_STATUS, REFUND_STATUS } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { appendAudit } from '../shared/audit.mjs';
import { withTransaction } from '../shared/db.mjs';
import { StructuredLogger } from '../shared/logging.mjs';

const logger = new StructuredLogger();

function getPaymentSecret() {
  const key = process.env.PAYMENT_SECRET || 'campus-market-payment-secret-dev';
  return crypto.createHash('sha256').update(key).digest();
}

/** 计算支付回调签名（HMAC-SHA256）。 */
export function computePaymentSignature({ orderNo, callbackToken, amountCents }) {
  const mac = crypto.createHmac('sha256', getPaymentSecret());
  mac.update(`${orderNo}:${callbackToken}:${amountCents}`);
  return mac.digest('base64url');
}

/** 恒定时间校验支付签名。 */
export function verifyPaymentSignature({ orderNo, callbackToken, amountCents, signature }) {
  if (typeof signature !== 'string') return false;
  const expected = computePaymentSignature({ orderNo, callbackToken, amountCents });
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * 支付回调：校验签名 + 按回调令牌幂等去重（payments.callback_token 唯一），
 * 幂等记录持久化；重复回调不重复入账。签名/金额校验失败抛出对应错误。
 */
export function payCallback(db, { orderNo, callbackToken, amountCents, signature, correlationId } = {}) {
  if (typeof callbackToken !== 'string' || callbackToken === '') {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '回调令牌缺失');
  }
  const cid = correlationId ?? logger.newCorrelationId();
  logger.logPaymentCallback({ callbackToken, orderNo, amountCents, correlationId: cid });

  // 幂等：已处理过直接返回，不重复入账
  const existing = db.prepare('SELECT * FROM payments WHERE callback_token = ?').get(callbackToken);
  if (existing) {
    logger.logPaymentDuplicate({ callbackToken, orderNo, correlationId: cid });
    return { duplicate: true, status: existing.status };
  }

  if (!verifyPaymentSignature({ orderNo, callbackToken, amountCents, signature })) {
    logger.logPaymentSignatureFail({ callbackToken, correlationId: cid });
    throw new DomainError(ErrorCode.PAYMENT_SIGNATURE_INVALID);
  }

  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  if (Number(order.total_cents) !== Number(amountCents)) {
    throw new DomainError(ErrorCode.PAYMENT_AMOUNT_MISMATCH, '支付金额与订单金额不一致');
  }

  withTransaction(db, () => {
    const now = Date.now();
    db.prepare(
      `INSERT INTO payments (order_id, callback_token, status, amount_cents, signature, created_at, callback_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(order.id, callbackToken, PAYMENT_STATUS.SUCCEEDED, amountCents, signature, now, now);
    if (order.status === ORDER_STATUS.PENDING_PAYMENT) {
      db.prepare('UPDATE orders SET status = ?, updated_at = ?, paid_at = ? WHERE id = ?')
        .run(ORDER_STATUS.PAID, now, now, order.id);
    }
    appendAudit(db, {
      actorId: order.buyer_id, objectType: 'payment', objectId: callbackToken, orderNo,
      beforeState: order.status, afterState: ORDER_STATUS.PAID, reason: '支付成功',
    });
    logger.logPaymentSuccess({ callbackToken, orderNo, amountCents, correlationId: cid });
  });

  return { duplicate: false, status: PAYMENT_STATUS.SUCCEEDED };
}

// ---------------------------------------------------------------------------
// 退款与补偿队列（FR-07 / NFR-03）
// ---------------------------------------------------------------------------

/** 计算可退金额（整数分）：按订单金额与已发货状态；已完成/待付款/已取消不可退。 */
export function computeRefundableCents(orderStatus, totalCents) {
  if (orderStatus === ORDER_STATUS.COMPLETED || orderStatus === ORDER_STATUS.CANCELLED || orderStatus === ORDER_STATUS.PENDING_PAYMENT) {
    return 0;
  }
  // 已发货（pending_delivery/after_sale）与已付款（paid）在校内自提模式下均全额可退。
  return Number(totalCents);
}

/**
 * 退款申请：计算可退金额，调用退款网关；失败进入补偿队列（refunds.status=failed）并告警。
 * @param {function} [refundGateway] 可注入的沙箱退款网关，默认成功。
 */
export function refundOrder(db, orderId, actorId, { refundGateway, correlationId } = {}) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  const refundCents = computeRefundableCents(row.status, row.total_cents);
  if (refundCents <= 0) {
    throw new DomainError(ErrorCode.REFUND_NOT_ALLOWED, '当前状态不可退款');
  }
  const cid = correlationId ?? logger.newCorrelationId();
  logger.logRefundStart({ orderNo: row.order_no, refundCents, correlationId: cid });

  const now = Date.now();
  const tryRefund = () => {
    if (typeof refundGateway === 'function') {
      refundGateway({ orderNo: row.order_no, amountCents: refundCents });
    }
  };

  try {
    tryRefund();
  } catch (e) {
    // 进入补偿队列并告警
    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO refunds (order_id, amount_cents, status, retry_count, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`
      ).run(orderId, refundCents, REFUND_STATUS.FAILED, now, now);
      if (row.status !== ORDER_STATUS.AFTER_SALE) {
        db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
          .run(ORDER_STATUS.AFTER_SALE, now, orderId);
      }
      logger.logRefundFail({ orderNo: row.order_no, refundCents, error: String(e?.message ?? e), correlationId: cid });
      process.stderr.write(`[ALERT] 退款失败进入补偿队列：订单 ${row.order_no}，金额 ${refundCents} 分，原因 ${e?.message ?? e}\n`);
    });
    return { status: REFUND_STATUS.FAILED, refundCents, compensated: true };
  }

  withTransaction(db, () => {
    db.prepare(
      `INSERT INTO refunds (order_id, amount_cents, status, retry_count, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`
    ).run(orderId, refundCents, REFUND_STATUS.SUCCEEDED, now, now);
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .run(ORDER_STATUS.AFTER_SALE, now, orderId);
    appendAudit(db, {
      actorId, objectType: 'refund', objectId: row.order_no, orderNo: row.order_no,
      beforeState: row.status, afterState: ORDER_STATUS.AFTER_SALE, reason: '退款',
    });
    logger.logRefundSuccess({ orderNo: row.order_no, refundCents, correlationId: cid });
  });
  return { status: REFUND_STATUS.SUCCEEDED, refundCents, compensated: false };
}

/** 列出待补偿的失败退款记录（补偿队列）。 */
export function listCompensationQueue(db) {
  return db.prepare(
    `SELECT r.id, r.order_id, o.order_no, r.amount_cents, r.retry_count, r.status, r.updated_at
     FROM refunds r JOIN orders o ON o.id = r.order_id
     WHERE r.status = ? ORDER BY r.id ASC`
  ).all(REFUND_STATUS.FAILED);
}

/** 重试补偿队列中的退款，成功则标记成功。 */
export function retryRefund(db, refundId, { refundGateway } = {}) {
  const r = db.prepare('SELECT * FROM refunds WHERE id = ?').get(refundId);
  if (!r) throw new DomainError(ErrorCode.NOT_FOUND);
  if (typeof refundGateway === 'function') {
    refundGateway({ orderId: r.order_id, amountCents: r.amount_cents });
  }
  db.prepare('UPDATE refunds SET status = ?, retry_count = retry_count + 1, updated_at = ? WHERE id = ?')
    .run(REFUND_STATUS.SUCCEEDED, Date.now(), refundId);
}

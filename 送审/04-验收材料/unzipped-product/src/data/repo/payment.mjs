// src/data/repo/payment.mjs
// 支付与退款持久化仓储（FR-06 / FR-07 / NFR-03 / NFR-06）。
// 支付回调按令牌幂等去重并校验签名；退款失败进入补偿队列并告警。

import crypto from 'node:crypto';
import { withTx } from './tx.mjs';
import { DomainError, ErrorCode } from '../../shared/error-code.mjs';
import { ORDER_STATUS, PAYMENT_STATUS, REFUND_STATUS } from '../../shared/constants.mjs';
import { assertIntegerCents } from '../../shared/money.mjs';
import { appendAudit, structuredLog } from '../../shared/audit.mjs';
import { logger } from '../../shared/logging.mjs';
import { randomToken } from '../../shared/crypto.mjs';
import { getOrder, getOrderById, transitionOrderRaw } from './order.mjs';

function paymentKey() {
  return process.env.PAYMENT_SIGN_KEY || 'campus-market-pay-sign-key';
}

/** 计算支付回调签名：HMAC-SHA256(callbackToken|orderNo|amountCents)。 */
export function computePaymentSignature({ callbackToken, orderNo, amountCents }) {
  const payload = `${callbackToken}|${orderNo}|${amountCents}`;
  return crypto.createHmac('sha256', paymentKey()).update(payload).digest('base64url');
}

/**
 * 创建支付单（下单后调用）：返回 callbackToken 与签名。
 * 沙箱支付环境：不接入真实第三方。
 */
export function createPayment(db, { orderId, orderNo, amountCents }) {
  assertIntegerCents(amountCents, 'amountCents');
  const callbackToken = randomToken(16);
  const signature = computePaymentSignature({ callbackToken, orderNo, amountCents });
  return withTx(db, (tx) => {
    const info = tx.prepare(
      `INSERT INTO payments (order_id, callback_token, status, amount_cents, signature, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(orderId, callbackToken, PAYMENT_STATUS.PENDING, amountCents, signature, Date.now());
    return {
      paymentId: Number(info.lastInsertRowid),
      callbackToken,
      signature,
      amountCents,
    };
  });
}

/**
 * 支付回调（FR-06）：校验签名 + 按回调令牌幂等去重（持久化）。
 * 服务重启后重复回调仍不重复入账、不重复发货。
 * 返回 { duplicate, order }；重复回调 duplicate=true。
 */
export function handlePaymentCallback(db, { callbackToken, orderNo, amountCents, signature } = {}) {
  const correlationId = logger.newCorrelationId();
  logger.logPaymentCallback({ callbackToken, orderNo, amountCents, correlationId });

  // 1. 签名校验（幂等令牌 + 订单号 + 金额）。
  const expected = computePaymentSignature({ callbackToken, orderNo, amountCents });
  if (typeof signature !== 'string' || !timingSafeEqualStr(signature, expected)) {
    logger.logPaymentSignatureFail({ callbackToken, correlationId });
    throw new DomainError(ErrorCode.PAYMENT_SIGNATURE_INVALID, '支付回调签名校验失败');
  }

  return withTx(db, (tx) => {
    const payment = tx.prepare('SELECT * FROM payments WHERE callback_token = ?').get(callbackToken);
    if (!payment) throw new DomainError(ErrorCode.NOT_FOUND, '支付单不存在');

    // 2. 幂等去重：已成功则直接返回，不重复入账。
    if (payment.status === PAYMENT_STATUS.SUCCEEDED) {
      logger.logPaymentDuplicate({ callbackToken, orderNo, correlationId });
      return { duplicate: true, order: getOrderById(tx, payment.order_id) };
    }

    // 3. 金额一致性校验。
    if (payment.amount_cents !== amountCents) {
      throw new DomainError(ErrorCode.PAYMENT_AMOUNT_MISMATCH, '支付金额不匹配');
    }

    // 4. 记录成功并迁移订单 pending_payment -> paid。
    const now = Date.now();
    tx.prepare('UPDATE payments SET status = ?, callback_at = ? WHERE id = ?')
      .run(PAYMENT_STATUS.SUCCEEDED, now, payment.id);

    const order = getOrderById(tx, payment.order_id);
    if (order && order.status === ORDER_STATUS.PENDING_PAYMENT) {
      transitionOrderRaw(tx, order.orderNo, ORDER_STATUS.PAID, { reason: 'payment_callback' });
    }

    appendAudit(tx, {
      actorId: null, objectType: 'payment', objectId: String(payment.id), orderNo,
      beforeState: PAYMENT_STATUS.PENDING, afterState: PAYMENT_STATUS.SUCCEEDED, reason: 'payment_callback',
    });
    logger.logPaymentSuccess({ callbackToken, orderNo, amountCents, correlationId });
    structuredLog({ level: 'info', event: 'payment.callback.success', data: { callbackToken, orderNo, amountCents } });

    return { duplicate: false, order: getOrderById(tx, payment.order_id) };
  });
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * 计算可退金额（FR-07）：按订单金额与已发货状态。
 * 未发货（pending_payment/paid/pending_delivery）可全额退；已完成按整单金额（无物流，首版校内自提）。
 */
export function getRefundableAmount(db, orderNo) {
  const order = getOrder(db, orderNo);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND, '订单不存在');
  if (order.status === ORDER_STATUS.CANCELLED) return 0;
  return order.totalCents;
}

/**
 * 发起退款（FR-07 / NFR-03）：事务内创建退款单；失败进入补偿队列并告警。
 */
export function refundOrder(db, { orderNo, actorId, reason } = {}) {
  const correlationId = logger.newCorrelationId();
  const order = getOrder(db, orderNo);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND, '订单不存在');

  const refundCents = getRefundableAmount(db, orderNo);
  if (refundCents <= 0) {
    throw new DomainError(ErrorCode.REFUND_NOT_ALLOWED, '当前订单无可退金额');
  }
  logger.logRefundStart({ orderNo, refundCents, correlationId });

  return withTx(db, (tx) => {
    const now = Date.now();
    const info = tx.prepare(
      `INSERT INTO refunds (order_id, amount_cents, status, retry_count, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)`
    ).run(order.id, refundCents, REFUND_STATUS.PROCESSING, now, now);
    const refundId = Number(info.lastInsertRowid);

    // 沙箱退款：模拟即时成功；真实环境失败时进入补偿队列。
    let status = REFUND_STATUS.SUCCEEDED;
    try {
      // 此处接入沙箱退款网关（占位，无第三方付费）。
    } catch (e) {
      status = REFUND_STATUS.FAILED;
    }

    if (status === REFUND_STATUS.FAILED) {
      tx.prepare('UPDATE refunds SET status = ?, retry_count = retry_count + 1, updated_at = ? WHERE id = ?')
        .run(REFUND_STATUS.FAILED, now, refundId);
      logger.logRefundFail({ orderNo, refundCents, error: 'refund_gateway_failed', correlationId });
      appendAudit(tx, {
        actorId: actorId ?? null, objectType: 'refund', objectId: String(refundId), orderNo,
        beforeState: order.status, afterState: REFUND_STATUS.FAILED, reason: reason ?? 'refund_fail_queued',
      });
      structuredLog({ level: 'error', event: 'refund.fail.queued', data: { refundId, orderNo, refundCents } });
      return { refundId, status: REFUND_STATUS.FAILED, queued: true, refundCents };
    }

    tx.prepare('UPDATE refunds SET status = ?, updated_at = ? WHERE id = ?').run(REFUND_STATUS.SUCCEEDED, now, refundId);
    // 退款成功后订单进入售后中（若为已付款/待交付），管理员后续完成或取消。
    if (order.status === ORDER_STATUS.PAID || order.status === ORDER_STATUS.PENDING_DELIVERY) {
      transitionOrderRaw(tx, orderNo, ORDER_STATUS.AFTER_SALE, { actorId: actorId ?? null, reason: 'refund_success' });
    }
    appendAudit(tx, {
      actorId: actorId ?? null, objectType: 'refund', objectId: String(refundId), orderNo,
      beforeState: REFUND_STATUS.PROCESSING, afterState: REFUND_STATUS.SUCCEEDED, reason: reason ?? 'refund_success',
    });
    logger.logRefundSuccess({ orderNo, refundCents, correlationId });

    return { refundId, status: REFUND_STATUS.SUCCEEDED, queued: false, refundCents };
  });
}

/** 补偿队列重试：处理 failed 状态退款（FR-07）。 */
export function retryFailedRefunds(db) {
  const rows = db.prepare("SELECT * FROM refunds WHERE status = ?").all(REFUND_STATUS.FAILED);
  const results = [];
  for (const r of rows) {
    const order = getOrderById(db, r.order_id);
    if (order) results.push(refundOrder(db, { orderNo: order.orderNo, reason: 'compensation_retry' }));
  }
  return results;
}

/** 列出补偿队列（failed 退款单）。 */
export function listCompensationQueue(db) {
  return db.prepare("SELECT * FROM refunds WHERE status = ?").all(REFUND_STATUS.FAILED);
}

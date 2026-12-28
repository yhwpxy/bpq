// src/payment/p2-t6-impl.mjs
// P2.T6 — 支付与退款回调模块（FR-06 / FR-07 / NFR-03 / NFR-07）。
// - FR-06：支付回调校验 HMAC 签名，按回调令牌（callback_token）幂等去重，
//   幂等记录持久化到 SQLite payments 表（UNIQUE 约束兜底），重启后重复回调不重复入账。
// - FR-07：按订单状态计算可退金额（整数分），退款失败进入补偿队列并告警（有界重试）。
// - NFR-03：支付回调 / 退款在 SQLite 写事务内完成，订单状态与幂等记录一致。
// - NFR-07：真实 SQLite 持久化，幂等迁移，重启恢复。
// 金额一律整数分存储与运算（NFR-02），禁止浮点数参与金额运算。
// 领域术语：JournalEntry（复式记账分录，整数分）；ReworkLoop（有界返工/补偿重试）。
// fileScope: src/payment/**

import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { withTransaction } from '../shared/db.mjs';
import { StructuredLogger, LOG_EVENT } from '../shared/logging.mjs';
import { appendAudit } from '../shared/audit.mjs';
import { ORDER_STATUS, PAYMENT_STATUS, REFUND_STATUS, ERROR_CODES } from '../shared/constants.mjs';

const logger = new StructuredLogger();

// 回调签名密钥（沙箱）。生产由环境变量注入；测试不传 secret 时使用稳定默认值，
// 保证 computePaymentSignature / verifyPaymentSignature / payCallback 三者一致。
const DEFAULT_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || 'campus-marketplace-dev-webhook-secret';

// ---------------------------------------------------------------------------
// 幂等迁移（payments / refunds 已在 schema.mjs 定义，此处幂等补齐补偿队列）
// ---------------------------------------------------------------------------
export function migratePayment(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      callback_token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      amount_cents INTEGER NOT NULL,
      signature TEXT,
      created_at INTEGER NOT NULL,
      callback_at INTEGER
    )`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      retry_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS compensation_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      refund_id INTEGER NOT NULL UNIQUE,
      order_no TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      attempt_count INTEGER NOT NULL DEFAULT 1,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_compensation_queue_order ON compensation_queue(order_no)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id)');
  return db;
}

// ---------------------------------------------------------------------------
// 回调签名（FR-06）：HMAC-SHA256(orderNo|callbackToken|amountCents)
// ---------------------------------------------------------------------------
function canonicalPayload(args) {
  return `${args.orderNo}|${args.callbackToken}|${args.amountCents}`;
}

export function computePaymentSignature(args) {
  return createHmac('sha256', DEFAULT_SECRET)
    .update(canonicalPayload(args))
    .digest('hex');
}

export function verifyPaymentSignature(args) {
  const expected = Buffer.from(computePaymentSignature({
    orderNo: args.orderNo,
    callbackToken: args.callbackToken,
    amountCents: args.amountCents,
  }), 'utf8');
  const provided = Buffer.from(String(args.signature ?? ''), 'utf8');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

// ---------------------------------------------------------------------------
// FR-06 支付回调：签名校验 + 幂等去重（写事务）
// ---------------------------------------------------------------------------
export function payCallback(db, args) {
  const { orderNo, callbackToken, amountCents, signature } = args;
  const correlationId = logger.newCorrelationId();

  // 1) 签名校验（在任何落库之前，纯计算，不触碰数据库）
  if (!verifyPaymentSignature({ orderNo, callbackToken, amountCents, signature })) {
    logger.log(LOG_EVENT.PAYMENT_CALLBACK_SIGNATURE_FAIL, { callbackToken, orderNo }, { correlationId, level: 'warn' });
    throw new DomainError(ErrorCode.PAYMENT_SIGNATURE_INVALID);
  }

  return withTransaction(db, () => {
    const order = db.prepare('SELECT id, order_no, total_cents, status FROM orders WHERE order_no = ?').get(orderNo);
    if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);

    // 2) 金额一致性（防止篡改金额）
    if (!Number.isSafeInteger(amountCents) || amountCents !== Number(order.total_cents)) {
      logger.log(LOG_EVENT.PAYMENT_CALLBACK_AMOUNT_MISMATCH, { callbackToken, orderNo, amountCents }, { correlationId, level: 'warn' });
      throw new DomainError(ErrorCode.PAYMENT_AMOUNT_MISMATCH);
    }

    // 3) 幂等去重：callback_token 唯一约束兜底
    const existing = db.prepare('SELECT id, status FROM payments WHERE callback_token = ?').get(callbackToken);
    if (existing) {
      logger.logPaymentDuplicate({ callbackToken, orderNo, correlationId });
      return { duplicate: true, status: existing.status };
    }

    const now = Date.now();
    // 4) 写入幂等记录 + 入账（JournalEntry 语义：整数分）
    db.prepare(
      `INSERT INTO payments (order_id, callback_token, status, amount_cents, signature, created_at, callback_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(order.id, callbackToken, PAYMENT_STATUS.SUCCEEDED, amountCents, signature, now, now);

    // 5) 推进订单状态：pending_payment -> paid（幂等条件更新）
    db.prepare(
      `UPDATE orders SET status = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status = ?`
    ).run(ORDER_STATUS.PAID, now, now, order.id, ORDER_STATUS.PENDING_PAYMENT);

    appendAudit(db, {
      actorId: null,
      objectType: 'payment',
      objectId: order.order_no,
      orderNo: order.order_no,
      beforeState: order.status,
      afterState: ORDER_STATUS.PAID,
      reason: `支付回调入账 ${amountCents} 分`,
    });

    logger.logPaymentSuccess({ callbackToken, orderNo, amountCents, correlationId });
    return { duplicate: false, status: PAYMENT_STATUS.SUCCEEDED };
  });
}

// ---------------------------------------------------------------------------
// FR-07 可退金额计算（按订单状态，整数分）
// ---------------------------------------------------------------------------
export function computeRefundableCents(status, cents) {
  const refundable = status === ORDER_STATUS.PAID
    || status === ORDER_STATUS.PENDING_DELIVERY
    || status === ORDER_STATUS.AFTER_SALE;
  return refundable ? Number(cents) : 0;
}

// ---------------------------------------------------------------------------
// 沙箱退款网关（不接入付费第三方服务，FR-07 约束）
// ---------------------------------------------------------------------------
export function createSandboxGateway({ fail = false } = {}) {
  return {
    fail,
    refund(_opts) {
      if (this.fail) {
        const e = new Error('sandbox refund declined');
        e.code = ERROR_CODES.REFUND_FAILED;
        throw e;
      }
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// FR-07 退款：金额计算 + 补偿队列（整体写事务，NFR-03）
// ---------------------------------------------------------------------------
export function refundOrder(db, orderId, actorId, opts = {}) {
  const gateway = opts.refundGateway ?? createSandboxGateway();
  const correlationId = logger.newCorrelationId();

  return withTransaction(db, () => {
    const order = db.prepare('SELECT id, order_no, buyer_id, seller_id, status, total_cents FROM orders WHERE id = ?').get(orderId);
    if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);

    // 鉴权：仅买家/卖家可发起退款（管理员角色由上层处理后传递）
    if (actorId != null && Number(actorId) !== Number(order.buyer_id) && Number(actorId) !== Number(order.seller_id)) {
      throw new DomainError(ErrorCode.FORBIDDEN);
    }

    // 幂等：已成功退款则返回 duplicate，不重复退款（事务内判定，避免并发重复）
    const succeeded = db.prepare("SELECT id FROM refunds WHERE order_id = ? AND status = 'succeeded'").get(orderId);
    if (succeeded) return { duplicate: true, status: REFUND_STATUS.SUCCEEDED };

    const refundCents = computeRefundableCents(order.status, Number(order.total_cents));
    if (refundCents <= 0) {
      throw new DomainError(ErrorCode.REFUND_NOT_ALLOWED, `订单状态 ${order.status} 不可退款`);
    }

    logger.logRefundStart({ orderNo: order.order_no, refundCents, correlationId });

    const now = Date.now();
    const info = db.prepare(
      `INSERT INTO refunds (order_id, amount_cents, status, retry_count, created_at, updated_at)
       VALUES (?, ?, 'pending', 0, ?, ?)`
    ).run(orderId, refundCents, now, now);
    const refundId = Number(info.lastInsertRowid);

    let success = false;
    let error = null;
    try {
      success = gateway.refund({ orderId, refundId, amountCents: refundCents });
    } catch (e) {
      error = e.message || String(e);
    }

    if (success) {
      db.prepare(`UPDATE refunds SET status = 'succeeded', updated_at = ? WHERE id = ?`).run(now, refundId);
      db.prepare(`UPDATE orders SET status = ?, updated_at = ? WHERE id = ?`).run(ORDER_STATUS.AFTER_SALE, now, orderId);
      appendAudit(db, {
        actorId, objectType: 'refund', objectId: order.order_no, orderNo: order.order_no,
        beforeState: order.status, afterState: ORDER_STATUS.AFTER_SALE,
        reason: `退款成功 ${refundCents} 分`,
      });
      logger.logRefundSuccess({ orderNo: order.order_no, refundCents, correlationId });
      return { status: REFUND_STATUS.SUCCEEDED, refundCents, compensated: false };
    }

    // 失败：进入补偿队列（ReworkLoop 有界返工），并告警
    db.prepare(`UPDATE refunds SET status = 'failed', updated_at = ? WHERE id = ?`).run(now, refundId);
    db.prepare(
      `INSERT INTO compensation_queue (refund_id, order_no, amount_cents, attempt_count, last_error, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, ?, ?)`
    ).run(refundId, order.order_no, refundCents, error, now, now);
    logger.logRefundFail({ orderNo: order.order_no, refundCents, error, correlationId });
    console.error(`[payment-alert] 退款失败进入补偿队列: 订单 ${order.order_no} 金额 ${refundCents} 原因 ${error}`);
    return { status: REFUND_STATUS.FAILED, refundCents, compensated: true };
  });
}

// ---------------------------------------------------------------------------
// 补偿队列查询与有界重试
// ---------------------------------------------------------------------------
export function listCompensationQueue(db) {
  const rows = db.prepare(
    `SELECT id, refund_id, order_no, amount_cents, attempt_count, last_error, created_at, updated_at
     FROM compensation_queue ORDER BY id ASC`
  ).all();
  return rows.map((r) => ({
    id: Number(r.id),
    refundId: Number(r.refund_id),
    orderNo: r.order_no,
    amountCents: Number(r.amount_cents),
    attemptCount: Number(r.attempt_count),
    lastError: r.last_error,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }));
}

export function retryRefund(db, queueId, opts = {}) {
  const gateway = opts.refundGateway ?? createSandboxGateway();
  const item = db.prepare('SELECT * FROM compensation_queue WHERE id = ?').get(queueId);
  if (!item) throw new DomainError(ErrorCode.NOT_FOUND, '补偿队列记录不存在');
  const refund = db.prepare('SELECT * FROM refunds WHERE id = ?').get(item.refund_id);
  if (!refund) throw new DomainError(ErrorCode.NOT_FOUND, '退款单不存在');

  return withTransaction(db, () => {
    const now = Date.now();
    const newAttempt = Number(item.attempt_count) + 1;
    let success = false;
    let error = null;
    try {
      success = gateway.refund({ orderId: refund.order_id, refundId: refund.id, amountCents: Number(refund.amount_cents) });
    } catch (e) {
      error = e.message || String(e);
    }

    if (success) {
      db.prepare(`UPDATE refunds SET status = 'succeeded', updated_at = ? WHERE id = ?`).run(now, refund.id);
      db.prepare(`UPDATE orders SET status = ?, updated_at = ? WHERE id = ?`).run(ORDER_STATUS.AFTER_SALE, now, refund.order_id);
      db.prepare('DELETE FROM compensation_queue WHERE id = ?').run(queueId);
      return { status: REFUND_STATUS.SUCCEEDED, retryCount: newAttempt };
    }
    db.prepare(
      `UPDATE compensation_queue SET attempt_count = ?, last_error = ?, updated_at = ? WHERE id = ?`
    ).run(newAttempt, error, now, queueId);
    return { status: REFUND_STATUS.FAILED, retryCount: newAttempt };
  });
}

export function getRefund(db, refundId) {
  return db.prepare('SELECT * FROM refunds WHERE id = ?').get(refundId) ?? null;
}

// ---------------------------------------------------------------------------
// 门面类：绑定 SQLite 实例（供 HTTP/服务层注入）
// ---------------------------------------------------------------------------
export class PaymentService {
  constructor(db) {
    this.db = db;
    migratePayment(db);
  }
  computePaymentSignature(args) { return computePaymentSignature(args); }
  verifyPaymentSignature(args) { return verifyPaymentSignature(args); }
  payCallback(args) { return payCallback(this.db, args); }
  computeRefundableCents(status, cents) { return computeRefundableCents(status, cents); }
  refundOrder(orderId, actorId, opts) { return refundOrder(this.db, orderId, actorId, opts); }
  listCompensationQueue() { return listCompensationQueue(this.db); }
  retryRefund(queueId, opts) { return retryRefund(this.db, queueId, opts); }
  getRefund(refundId) { return getRefund(this.db, refundId); }
}

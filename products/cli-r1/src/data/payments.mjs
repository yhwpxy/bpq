/**
 * payments / payment_callbacks 仓储与支付回调幂等入账（FR-06 / NFR-03 / NFR-05）。
 *
 * `applyPaymentCallback(db, normalized)` 在单个 `BEGIN IMMEDIATE` 写事务内：
 *   1) 先查 `payment_callbacks` 主键：命中 → 返回 duplicate（带 firstSeenAt，不重复入账）；
 *   2) 订单不存在 → ORDER_NOT_FOUND（不落幂等行）；
 *   3) 金额/订单不匹配 → 写 `result='rejected'` 幂等行并返回 { result:'rejected', code, ... }（由调用方提交后抛 409）；
 *   4) status='failed' → 只写幂等行，订单保持待付款；
 *   5) status='succeeded' → 写幂等行 + payments.succeeded + orders paid（条件更新）+ payment.succeeded 审计。
 * 并发同一 callbackToken 只能有一个 applied：BEGIN IMMEDIATE 串行化 + 主键/UNIQUE 约束兜底。
 */
import {
  AppError, ERROR_CODES, ORDER_STATUS, PAYMENT, PAYMENT_STATUS, assertAction, buildSandboxCallback,
  nowIso,
} from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { writeAudit } from './audit.mjs';
import { all, get, run } from './sql.mjs';
import { paymentRowToView } from './mappers.mjs';
import {
  findById as findOrderById, findByIdOrNo, findByOrderNo as findOrderByNo, loadView as loadOrderView,
} from './orders.mjs';

export function findById(db, id) {
  return get(db, 'SELECT * FROM payments WHERE id = ?', id);
}

export function findByOrderId(db, orderId) {
  return get(db, 'SELECT * FROM payments WHERE order_id = ?', orderId);
}

export function findByOrderNo(db, orderNo) {
  return get(db, 'SELECT * FROM payments WHERE order_no = ?', orderNo);
}

export function findByCallbackToken(db, callbackToken) {
  return get(db, 'SELECT * FROM payments WHERE callback_token = ?', callbackToken);
}

export function findCallback(db, callbackToken) {
  return get(db, 'SELECT * FROM payment_callbacks WHERE callback_token = ?', callbackToken);
}

export function listCallbacksByOrder(db, orderId) {
  return all(db, 'SELECT * FROM payment_callbacks WHERE order_id = ? ORDER BY received_at ASC', orderId);
}

/** payment_callbacks 行 → 视图（含 callbackToken，仅用于内部/日志字段，日志会脱敏）。 */
export function callbackToView(row) {
  if (!row) return null;
  return {
    callbackToken: row.callback_token,
    orderNo: row.order_no,
    orderId: row.order_id ?? null,
    providerTransactionId: row.provider_transaction_id ?? null,
    amountCents: row.amount_cents,
    status: row.status,
    result: row.result,
    rejectReason: row.reject_reason ?? null,
    receivedAt: row.received_at,
    processedAt: row.processed_at ?? null,
  };
}

function pickField(payload, camel, snake) {
  return payload[camel] !== undefined ? payload[camel] : payload[snake];
}

/**
 * 处理已验签、已归一化的支付回调。
 * @param {object} payload normalizeCallbackPayload 的输出（camelCase 或 snake_case）
 * @param {{ now?: string, ip?: string | null }} [options]
 * @returns {object} result: 'applied' | 'duplicate' | 'rejected'
 */
export function applyPaymentCallback(db, payload = {}, options = {}) {
  const callbackToken = String(pickField(payload, 'callbackToken', 'callback_token') ?? '').trim();
  const orderNo = String(pickField(payload, 'orderNo', 'order_no') ?? '').trim();
  const amountCents = pickField(payload, 'amountCents', 'amount_cents');
  const providerTransactionId = pickField(payload, 'providerTransactionId', 'provider_transaction_id') ?? null;
  const callbackStatus = pickField(payload, 'status', 'status');
  const paidAt = pickField(payload, 'paidAt', 'paid_at') ?? null;
  if (!callbackToken || !orderNo) throw new TypeError('applyPaymentCallback 需要 callbackToken 与 orderNo');
  if (callbackStatus !== PAYMENT.CALLBACK_STATUS.SUCCEEDED && callbackStatus !== PAYMENT.CALLBACK_STATUS.FAILED) {
    throw new AppError(ERROR_CODES.PAYMENT_CALLBACK_INVALID, 'status 必须为 succeeded 或 failed');
  }
  const now = options.now ?? nowIso();
  const ip = options.ip ?? null;

  return withWriteTransaction(db, (tx) => {
    // 1) 幂等命中（Primary Key 查一次，含重启后/并发后的重复回调）
    const existing = findCallback(tx, callbackToken);
    if (existing) {
      const orderRow = existing.order_id
        ? findOrderById(tx, existing.order_id)
        : findOrderByNo(tx, existing.order_no);
      return {
        result: 'duplicate',
        duplicate: true,
        applied: false,
        rejected: false,
        orderNo: existing.order_no,
        status: existing.status,
        callbackResult: existing.result,
        firstSeenAt: existing.received_at,
        callback: callbackToView(existing),
        order: orderRow ? loadOrderView(tx, orderRow.id) : null,
      };
    }

    // 2) 订单必须存在（不存在不落幂等行）
    const order = findOrderByNo(tx, orderNo);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderNo } });
    const payment = findByOrderId(tx, order.id);
    if (!payment) throw new AppError(ERROR_CODES.PAYMENT_NOT_FOUND, '支付记录不存在', { details: { orderId: order.id } });

    const recordRejected = (code, message, details) => {
      run(
        tx,
        `INSERT INTO payment_callbacks (callback_token, order_no, order_id, provider_transaction_id, amount_cents,
           status, result, reject_reason, received_at, processed_at)
         VALUES (?, ?, ?, ?, ?, ?, 'rejected', ?, ?, ?)`,
        callbackToken, order.order_no, order.id, providerTransactionId, amountCents,
        callbackStatus, code, now, now,
      );
      return {
        result: 'rejected',
        duplicate: false,
        applied: false,
        rejected: true,
        code,
        message,
        details,
        orderNo: order.order_no,
        orderId: order.id,
        status: callbackStatus,
        callbackToken,
        amountCents,
        callback: callbackToView(findCallback(tx, callbackToken)),
        order: loadOrderView(tx, order.id),
      };
    };

    // 3) 订单/金额不匹配 → 落 rejected 幂等行（事务提交后由调用方抛 409）
    if (payment.order_no !== order.order_no) {
      return recordRejected(ERROR_CODES.PAYMENT_ORDER_MISMATCH, '支付回调与订单不匹配', {
        orderNo: order.order_no, paymentOrderNo: payment.order_no,
      });
    }
    if (amountCents !== payment.amount_cents || amountCents !== order.total_cents) {
      return recordRejected(ERROR_CODES.PAYMENT_AMOUNT_MISMATCH, '支付金额与订单金额不一致', {
        orderNo: order.order_no, orderId: order.id,
        expectedAmountCents: payment.amount_cents, actualAmountCents: amountCents,
      });
    }

    // 4) 失败回调：写幂等行，订单与支付单保持待付款（不重复入账）
    if (callbackStatus === PAYMENT.CALLBACK_STATUS.FAILED) {
      run(
        tx,
        `INSERT INTO payment_callbacks (callback_token, order_no, order_id, provider_transaction_id, amount_cents,
           status, result, reject_reason, received_at, processed_at)
         VALUES (?, ?, ?, ?, ?, 'failed', 'applied', NULL, ?, ?)`,
        callbackToken, order.order_no, order.id, providerTransactionId, amountCents, now, now,
      );
      return {
        result: 'applied',
        duplicate: false,
        applied: true,
        rejected: false,
        orderNo: order.order_no,
        orderId: order.id,
        status: PAYMENT.CALLBACK_STATUS.FAILED,
        callbackStatus,
        amountCents,
        providerTransactionId,
        callback: callbackToView(findCallback(tx, callbackToken)),
        order: loadOrderView(tx, order.id),
      };
    }

    // 5) 成功回调：状态机校验 pending_payment → paid
    const { from, to } = assertAction(order.status, 'pay_success');
    const effectivePaidAt = paidAt ?? now;
    run(
      tx,
      `INSERT INTO payment_callbacks (callback_token, order_no, order_id, provider_transaction_id, amount_cents,
         status, result, reject_reason, received_at, processed_at)
       VALUES (?, ?, ?, ?, ?, 'succeeded', 'applied', NULL, ?, ?)`,
      callbackToken, order.order_no, order.id, providerTransactionId, amountCents, now, now,
    );
    const paymentResult = run(
      tx,
      `UPDATE payments SET status = 'succeeded', provider_transaction_id = ?, paid_at = ?, updated_at = ?
       WHERE id = ? AND status = 'pending'`,
      providerTransactionId, effectivePaidAt, now, payment.id,
    );
    if (paymentResult.changes !== 1) {
      throw new AppError(ERROR_CODES.ORDER_ALREADY_PAID, '支付单已处理，请勿重复支付', { details: { orderId: order.id } });
    }
    const orderResult = run(
      tx,
      `UPDATE orders SET status = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status = ?`,
      to, effectivePaidAt, now, order.id, from,
    );
    if (orderResult.changes !== 1) {
      throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, '订单状态已变化，支付未入账', {
        details: { orderId: order.id, from, to },
      });
    }
    const audit = writeAudit(tx, {
      actorId: null,
      actorRole: 'system',
      action: 'payment.succeeded',
      objectType: 'order',
      objectId: order.id,
      orderNo: order.order_no,
      beforeState: { status: from, paymentStatus: payment.status },
      afterState: { status: to, paymentStatus: PAYMENT_STATUS.SUCCEEDED, providerTransactionId, amountCents },
      ip,
      createdAt: now,
    });
    return {
      result: 'applied',
      duplicate: false,
      applied: true,
      rejected: false,
      orderNo: order.order_no,
      orderId: order.id,
      status: 'paid',
      callbackStatus,
      amountCents,
      providerTransactionId,
      paidAt: effectivePaidAt,
      from,
      to,
      firstSeenAt: now,
      callback: callbackToView(findCallback(tx, callbackToken)),
      payment: paymentRowToView(findByOrderId(tx, order.id)),
      order: loadOrderView(tx, order.id),
      auditId: audit.id,
    };
  });
}

/**
 * 沙箱支付（POST /api/orders/:id/pay）：构造已签名回调并走与 webhook 相同的 applyPaymentCallback。
 * @param {{ orderId?: string, idOrNo?: string, buyerId?: string, secret: string, now?: string, ip?: string | null }} input
 */
export function payOrderSandbox(db, input = {}) {
  const key = input.orderId ?? input.idOrNo ?? input.orderNo;
  if (!key) throw new TypeError('payOrderSandbox 需要 orderId');
  const order = findByIdOrNo(db, key);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key } });
  if (input.buyerId && input.buyerId !== order.buyer_id) {
    throw new AppError(ERROR_CODES.FORBIDDEN, '仅买家可支付该订单', {
      details: { audit: true, requiredPermission: 'order.buyer' },
    });
  }
  if (order.status === ORDER_STATUS.PAID) throw new AppError(ERROR_CODES.ORDER_ALREADY_PAID);
  if (order.status !== ORDER_STATUS.PENDING_PAYMENT) {
    throw new AppError(ERROR_CODES.ORDER_NOT_PAYABLE, `订单当前状态 ${order.status} 不可支付`, {
      details: { status: order.status },
    });
  }
  const payment = findByOrderId(db, order.id);
  if (!payment) throw new AppError(ERROR_CODES.PAYMENT_NOT_FOUND, '支付记录不存在', { details: { orderId: order.id } });
  const now = input.now ?? nowIso();
  const sandbox = buildSandboxCallback({
    secret: input.secret,
    orderNo: order.order_no,
    amountCents: order.total_cents,
    status: PAYMENT.CALLBACK_STATUS.SUCCEEDED,
    paidAt: new Date(now),
  });
  try {
    const outcome = applyPaymentCallback(db, sandbox.payload, { now, ip: input.ip ?? null });
    if (outcome.duplicate) throw new AppError(ERROR_CODES.ORDER_ALREADY_PAID);
    return outcome;
  } catch (error) {
    if (error instanceof AppError && error.code === ERROR_CODES.ORDER_INVALID_TRANSITION) {
      const latest = findByOrderId(db, order.id);
      if (latest?.status === PAYMENT_STATUS.SUCCEEDED) throw new AppError(ERROR_CODES.ORDER_ALREADY_PAID);
      throw new AppError(ERROR_CODES.ORDER_NOT_PAYABLE, '订单当前状态不可支付', { details: { status: order.status } });
    }
    throw error;
  }
}

export const payments = Object.freeze({
  findById, findByOrderId, findByOrderNo, findByCallbackToken, findCallback, listCallbacksByOrder,
  callbackToView, applyPaymentCallback, payOrderSandbox,
});

export default payments;

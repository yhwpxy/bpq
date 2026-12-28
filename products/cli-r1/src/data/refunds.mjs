/**
 * refunds / refund_compensations 仓储与退款事务（FR-07 / NFR-02 / NFR-03）。
 *
 * `createRefund`：单个 `BEGIN IMMEDIATE` 事务内完成 open_after_sale（如需）→ quoteRefund 试算（整数分）→
 *   成功：refunds(succeeded) + 订单 refund_closed→cancelled + 审计；
 *   沙箱失败（simulateFailure）：refunds(compensating) + refund_compensations(queued)，订单保持 after_sale。
 * `retryCompensation`：管理员重试 → 补偿 resolved、退款 compensated、订单 after_sale→cancelled，同一事务。
 */
import {
  AppError, ERROR_CODES, COMPENSATION_STATUS, ORDER_STATUS, REFUND_STATUS, assertAction, newId, nowIso, quoteRefund,
} from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { writeAudit } from './audit.mjs';
import { all, get, run } from './sql.mjs';
import { compensationRowToView, refundRowToView } from './mappers.mjs';
import { applyOrderAction, findById as findOrderById, findByIdOrNo as findOrderByIdOrNo, loadView as loadOrderView } from './orders.mjs';

const REFUNDABLE_STATUSES = Object.freeze([ORDER_STATUS.PAID, ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.COMPLETED, ORDER_STATUS.AFTER_SALE]);
const SHIPPED_STATUSES = Object.freeze([ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.COMPLETED]);

export function findRefundById(db, id) {
  return get(db, 'SELECT * FROM refunds WHERE id = ?', id);
}

export function listRefundsByOrder(db, orderId) {
  return all(db, 'SELECT * FROM refunds WHERE order_id = ? ORDER BY created_at ASC, id ASC', orderId);
}

/** 处理中退款（pending / compensating）；部分唯一索引 idx_refunds_active_order 兜底同订单仅一笔。 */
export function findActiveRefund(db, orderId) {
  return get(db, "SELECT * FROM refunds WHERE order_id = ? AND status IN ('pending', 'compensating') LIMIT 1", orderId);
}

export function findCompensationById(db, id) {
  return get(db, 'SELECT * FROM refund_compensations WHERE id = ?', id);
}

export function findCompensationByRefund(db, refundId) {
  return get(db, 'SELECT * FROM refund_compensations WHERE refund_id = ? ORDER BY created_at DESC LIMIT 1', refundId);
}

export function listCompensations(db, { status } = {}) {
  const rows = status
    ? all(db, 'SELECT * FROM refund_compensations WHERE status = ? ORDER BY created_at DESC, id DESC', status)
    : all(db, 'SELECT * FROM refund_compensations ORDER BY created_at DESC, id DESC');
  return rows.map(compensationRowToView);
}

/**
 * 买家申请退款（未发货 100% / 已发货 90%，扣 10% 履约费；全程整数分）。
 * @param {{ orderId?: string, idOrNo?: string, requestedBy?: string, reason?: string | null,
 *   simulateFailure?: boolean, ip?: string | null, now?: string }} input
 */
export function createRefund(db, input = {}) {
  const orderKey = input.orderId ?? input.idOrNo ?? input.orderNo;
  if (!orderKey) throw new TypeError('createRefund 需要 orderId');
  const simulateFailure = input.simulateFailure === true || input.simulateFailure === 1;
  const now = input.now ?? nowIso();
  const ip = input.ip ?? null;
  const rawReason = input.reason === undefined || input.reason === null ? '' : String(input.reason).trim();
  const reasonText = rawReason || null;

  return withWriteTransaction(db, (tx) => {
    const order = findOrderByIdOrNo(tx, orderKey);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: orderKey } });
    const requestedBy = input.requestedBy ?? input.requested_by ?? order.buyer_id;
    if (requestedBy !== order.buyer_id) {
      throw new AppError(ERROR_CODES.FORBIDDEN, '仅买家可申请退款', {
        details: { audit: true, requiredPermission: 'order.buyer' },
      });
    }
    const originalStatus = order.status;
    if (!REFUNDABLE_STATUSES.includes(originalStatus)) {
      throw new AppError(ERROR_CODES.REFUND_NOT_ALLOWED, `订单状态 ${originalStatus} 不允许退款`, {
        details: { status: originalStatus },
      });
    }
    if (findActiveRefund(tx, order.id)) {
      throw new AppError(ERROR_CODES.REFUND_ALREADY_EXISTS, '该订单已存在处理中的退款', { details: { orderId: order.id } });
    }

    const shipped = SHIPPED_STATUSES.includes(originalStatus);
    const refundedRow = get(
      tx,
      "SELECT COALESCE(SUM(amount_cents), 0) AS refunded FROM refunds WHERE order_id = ? AND status IN ('succeeded', 'compensated')",
      order.id,
    );
    const alreadyRefundedCents = Number(refundedRow?.refunded ?? 0);
    const quote = quoteRefund({ orderAmountCents: order.total_cents, shipped, alreadyRefundedCents });
    if (quote.refundableCents <= 0) {
      throw new AppError(ERROR_CODES.REFUND_AMOUNT_INVALID, '可退金额必须大于 0', {
        details: { refundableCents: quote.refundableCents, orderAmountCents: order.total_cents },
      });
    }

    // 1) 尚未进入售后 → 同一事务内 open_after_sale（写 order.status_changed 审计）
    const openedAfterSale = originalStatus !== ORDER_STATUS.AFTER_SALE;
    if (openedAfterSale) {
      applyOrderAction(tx, { orderId: order.id, action: 'open_after_sale', actorId: order.buyer_id, actorRole: 'buyer', reason: reasonText, ip, now });
    }
    const afterSaleTransition = assertAction(ORDER_STATUS.AFTER_SALE, 'refund_closed');

    const refundId = newId('rfd');
    if (!simulateFailure) {
      // 2a) 成功：refunds(succeeded) → 订单 after_sale → cancelled → 审计
      const providerRefundId = newId('sbx_rf');
      run(
        tx,
        `INSERT INTO refunds (id, order_id, order_no, requested_by, amount_cents, order_amount_cents, shipped, fee_cents,
           status, reason, provider_refund_id, failure_reason, created_at, updated_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        refundId, order.id, order.order_no, order.buyer_id, quote.refundableCents, order.total_cents,
        shipped ? 1 : 0, quote.feeCents, REFUND_STATUS.SUCCEEDED, reasonText, providerRefundId, now, now, now,
      );
      const closed = run(
        tx,
        'UPDATE orders SET status = ?, cancelled_at = ?, updated_at = ? WHERE id = ? AND status = ?',
        afterSaleTransition.to, now, now, order.id, ORDER_STATUS.AFTER_SALE,
      );
      if (closed.changes !== 1) {
        throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, '订单状态已变化，退款未完成', { details: { orderId: order.id, from: ORDER_STATUS.AFTER_SALE, to: afterSaleTransition.to } });
      }
      const audit = writeAudit(tx, {
        actorId: order.buyer_id, actorRole: 'buyer', action: 'refund.succeeded', objectType: 'order',
        objectId: order.id, orderNo: order.order_no, beforeState: { status: originalStatus },
        afterState: {
          status: afterSaleTransition.to, refundId, amountCents: quote.refundableCents, feeCents: quote.feeCents,
          shipped, providerRefundId, openedAfterSale,
        },
        reason: reasonText, ip, createdAt: now,
      });
      return {
        status: 'succeeded',
        success: true,
        simulatedFailure: false,
        refund: refundRowToView(findRefundById(tx, refundId)),
        compensation: null,
        order: loadOrderView(tx, order.id),
        quote: { ...quote },
        originalStatus,
        shipped,
        openedAfterSale,
        auditId: audit.id,
        events: {
          requested: { orderId: order.id, orderNo: order.order_no, refundableCents: quote.refundableCents, shipped, feeCents: quote.feeCents },
          succeeded: {
            refundId, orderId: order.id, orderNo: order.order_no, amountCents: quote.refundableCents,
            from: ORDER_STATUS.AFTER_SALE, to: afterSaleTransition.to,
          },
          failed: null,
        },
      };
    }

    // 2b) 沙箱退款失败：refunds(compensating) + refund_compensations(queued)，订单保持 after_sale
    const compensationId = newId('cmp');
    const failureCode = ERROR_CODES.REFUND_PROVIDER_FAILED;
    run(
      tx,
      `INSERT INTO refunds (id, order_id, order_no, requested_by, amount_cents, order_amount_cents, shipped, fee_cents,
         status, reason, provider_refund_id, failure_reason, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL)`,
      refundId, order.id, order.order_no, order.buyer_id, quote.refundableCents, order.total_cents,
      shipped ? 1 : 0, quote.feeCents, REFUND_STATUS.COMPENSATING, reasonText, failureCode, now, now,
    );
    run(
      tx,
      `INSERT INTO refund_compensations (id, refund_id, order_id, order_no, amount_cents, status, attempts,
         last_error, next_retry_at, created_at, updated_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, NULL)`,
      compensationId, refundId, order.id, order.order_no, quote.refundableCents,
      COMPENSATION_STATUS.QUEUED, failureCode, now, now, now,
    );
    const audit = writeAudit(tx, {
      actorId: order.buyer_id,
      actorRole: 'buyer',
      action: 'refund.failed',
      objectType: 'order',
      objectId: order.id,
      orderNo: order.order_no,
      beforeState: { status: originalStatus },
      afterState: {
        status: ORDER_STATUS.AFTER_SALE, refundId, refundStatus: REFUND_STATUS.COMPENSATING,
        compensationId, compensationStatus: COMPENSATION_STATUS.QUEUED, amountCents: quote.refundableCents,
        feeCents: quote.feeCents, shipped, openedAfterSale,
      },
      reason: failureCode,
      ip,
      createdAt: now,
    });
    return {
      status: 'compensating',
      success: false,
      simulatedFailure: true,
      refund: refundRowToView(findRefundById(tx, refundId)),
      compensation: compensationRowToView(findCompensationById(tx, compensationId)),
      order: loadOrderView(tx, order.id),
      quote: { ...quote },
      originalStatus,
      shipped,
      openedAfterSale,
      auditId: audit.id,
      events: {
        requested: { orderId: order.id, orderNo: order.order_no, refundableCents: quote.refundableCents, shipped, feeCents: quote.feeCents },
        succeeded: null,
        failed: {
          refundId, compensationId, orderId: order.id, orderNo: order.order_no,
          amountCents: quote.refundableCents, reason: failureCode, code: failureCode,
        },
      },
    };
  });
}

/**
 * 管理员重试补偿（POST /api/admin/compensations/:id/retry）：仅 queued 可重试。
 * 同一事务：补偿 resolved、退款 compensated、订单 after_sale → cancelled、审计。
 */
export function retryCompensation(db, input = {}) {
  const compensationId = input.compensationId ?? input.id;
  if (!compensationId) throw new TypeError('retryCompensation 需要 compensationId');
  const now = input.now ?? nowIso();

  return withWriteTransaction(db, (tx) => {
    const compensation = findCompensationById(tx, compensationId);
    if (!compensation) {
      throw new AppError(ERROR_CODES.COMPENSATION_NOT_FOUND, '补偿任务不存在', { details: { compensationId } });
    }
    if (compensation.status !== COMPENSATION_STATUS.QUEUED) {
      throw new AppError(ERROR_CODES.COMPENSATION_NOT_RETRYABLE, `补偿任务状态 ${compensation.status} 不可重试`, {
        details: { compensationId, status: compensation.status },
      });
    }
    const refund = findRefundById(tx, compensation.refund_id);
    if (!refund) throw new AppError(ERROR_CODES.REFUND_NOT_FOUND, '退款记录不存在', { details: { refundId: compensation.refund_id } });
    const order = findOrderById(tx, compensation.order_id);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: compensation.order_id } });
    const transition = assertAction(order.status, 'refund_closed');

    const compResult = run(
      tx,
      `UPDATE refund_compensations SET status = ?, attempts = attempts + 1, last_error = NULL, resolved_at = ?, updated_at = ?
       WHERE id = ? AND status = ?`,
      COMPENSATION_STATUS.RESOLVED, now, now, compensation.id, COMPENSATION_STATUS.QUEUED,
    );
    if (compResult.changes !== 1) throw new AppError(ERROR_CODES.COMPENSATION_NOT_RETRYABLE);
    const refundResult = run(
      tx,
      'UPDATE refunds SET status = ?, updated_at = ?, completed_at = ? WHERE id = ? AND status = ?',
      REFUND_STATUS.COMPENSATED, now, now, refund.id, REFUND_STATUS.COMPENSATING,
    );
    if (refundResult.changes !== 1) {
      throw new AppError(ERROR_CODES.REFUND_NOT_ALLOWED, '退款状态不允许补偿重试', { details: { status: refund.status } });
    }
    const orderResult = run(
      tx,
      'UPDATE orders SET status = ?, cancelled_at = ?, updated_at = ? WHERE id = ? AND status = ?',
      transition.to, now, now, order.id, transition.from,
    );
    if (orderResult.changes !== 1) {
      throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, '订单状态已变化，补偿重试未完成', {
        details: { orderId: order.id, from: transition.from, to: transition.to },
      });
    }
    const audit = writeAudit(tx, {
      actorId: input.adminId ?? null,
      actorRole: input.actorRole ?? 'admin',
      action: 'refund.succeeded',
      objectType: 'order',
      objectId: order.id,
      orderNo: order.order_no,
      beforeState: { status: order.status, refundStatus: refund.status, compensationStatus: compensation.status },
      afterState: {
        status: transition.to, refundStatus: REFUND_STATUS.COMPENSATED,
        compensationStatus: COMPENSATION_STATUS.RESOLVED, refundId: refund.id, compensationId: compensation.id,
        amountCents: refund.amount_cents, compensated: true,
      },
      reason: input.reason ?? null,
      ip: input.ip ?? null,
      createdAt: now,
    });
    return {
      compensation: compensationRowToView(findCompensationById(tx, compensation.id)),
      refund: refundRowToView(findRefundById(tx, refund.id)),
      order: loadOrderView(tx, order.id),
      events: {
        refundId: refund.id, compensationId: compensation.id, orderId: order.id,
        orderNo: order.order_no, amountCents: refund.amount_cents,
        from: transition.from, to: transition.to,
      },
      auditId: audit.id,
    };
  });
}

export const refunds = Object.freeze({
  findRefundById, listRefundsByOrder, findActiveRefund, findCompensationById, findCompensationByRefund,
  listCompensations, createRefund, retryCompensation,
});

export default refunds;

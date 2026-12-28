// src/order/p2-t5-impl.mjs
// P2.T5 — 订单状态机模块 (FR-05, NFR-07)
//
// 六态订单状态机：pending_payment(待付款) → paid(已付款) → pending_delivery(待交付)
//                 → completed(已完成) | after_sale(售后中) | cancelled(已取消)
//
// 设计契约（与 src/shared/constants.mjs、src/shared/error-code.mjs 对齐）：
// - 状态枚举与合法迁移表复用 ORDER_STATUS / ORDER_TRANSITIONS（单一事实来源）。
// - 非法状态迁移抛 DomainError 且携带稳定错误码（ErrorCode.INVALID_ORDER_STATE_TRANSITION）。
// - 订单不存在抛 DomainError(ErrorCode.ORDER_NOT_FOUND)。
// - 所有写迁移在 SQLite 写事务（BEGIN IMMEDIATE）内完成（NFR-03 / NFR-07）。
// - 金额以整数分（total_cents）存储，本模块不参与浮点金额运算（NFR-02）。
//
// 对外具名导出：canTransition / nextStates / transitionOrder / cancelOrder / OrderStateMachine。
// 默认导出 OrderStateMachine。

import { ORDER_STATUS, ORDER_TRANSITIONS, isValidTransition } from '../shared/constants.mjs';
import { ErrorCode, DomainError } from '../shared/error-code.mjs';

/** 状态是否可合法迁移（布尔，FR-05）。 */
export function canTransition(from, to) {
  return isValidTransition(from, to);
}

/** 某状态的全部合法后继状态数组（FR-05）。 */
export function nextStates(state) {
  return ORDER_TRANSITIONS[state] || [];
}

// 数据库行 -> 领域订单对象（camelCase，含 paidAt/completedAt）
function mapOrder(row) {
  if (!row) return null;
  return {
    id: row.id,
    orderNo: row.order_no,
    buyerId: row.buyer_id,
    sellerId: row.seller_id,
    status: row.status,
    totalCents: row.total_cents,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    paidAt: row.paid_at,
    completedAt: row.completed_at,
  };
}

function getOrder(db, orderId) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
}

/**
 * 执行一次订单状态迁移（写事务内）：
 * - 校验订单存在与迁移合法性，非法迁移抛稳定错误码。
 * - 迁移到 paid 记录 paid_at；迁移到 completed 记录 completed_at。
 * - 返回迁移后的订单对象（camelCase）。
 */
export function transitionOrder(db, orderId, toStatus, actorId = null, reason = null) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const order = getOrder(db, orderId);
    if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
    if (!canTransition(order.status, toStatus)) {
      throw new DomainError(ErrorCode.INVALID_ORDER_STATE_TRANSITION);
    }

    const now = Date.now();
    const fromStatus = order.status;
    if (toStatus === ORDER_STATUS.PAID) {
      db.prepare(
        'UPDATE orders SET status = ?, updated_at = ?, paid_at = ? WHERE id = ?'
      ).run(toStatus, now, now, orderId);
    } else if (toStatus === ORDER_STATUS.COMPLETED) {
      db.prepare(
        'UPDATE orders SET status = ?, updated_at = ?, completed_at = ? WHERE id = ?'
      ).run(toStatus, now, now, orderId);
    } else {
      db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
        .run(toStatus, now, orderId);
    }

    // 审计：只追加前后状态（FR-14），供运营按订单号检索
    try {
      db.prepare(
        `INSERT INTO audit_logs (actor_id, object_type, object_id, order_no, before_state, after_state, reason, created_at)
         VALUES (?, 'order', ?, ?, ?, ?, ?, ?)`
      ).run(actorId, String(orderId), order.order_no, fromStatus, toStatus, reason, now);
    } catch (_) {
      // 审计失败不应阻断主状态迁移（审计独立于状态机，避免污染主事务语义）
    }

    const updated = mapOrder(getOrder(db, orderId));
    db.exec('COMMIT');
    return updated;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * 取消订单：合法取消态（pending_payment / after_sale）→ cancelled，
 * 并在同一写事务内回退该订单预占的库存（StockPreoccupy 回退，NFR-03）。
 */
export function cancelOrder(db, orderId, actorId = null, reason = null) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const order = getOrder(db, orderId);
    if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
    if (!canTransition(order.status, ORDER_STATUS.CANCELLED)) {
      throw new DomainError(ErrorCode.INVALID_ORDER_STATE_TRANSITION);
    }

    // 按订单明细回退预占库存（不得为负）
    const items = db.prepare(
      'SELECT product_id, quantity FROM order_items WHERE order_id = ?'
    ).all(orderId);
    const releaseStmt = db.prepare(
      'UPDATE inventory SET reserved = MAX(0, reserved - ?) WHERE product_id = ?'
    );
    for (const item of items) {
      releaseStmt.run(item.quantity, item.product_id);
    }

    const now = Date.now();
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .run(ORDER_STATUS.CANCELLED, now, orderId);

    try {
      db.prepare(
        `INSERT INTO audit_logs (actor_id, object_type, object_id, order_no, before_state, after_state, reason, created_at)
         VALUES (?, 'order', ?, ?, ?, ?, ?, ?)`
      ).run(actorId, String(orderId), order.order_no, order.status, ORDER_STATUS.CANCELLED, reason, now);
    } catch (_) {
      // 审计失败不阻断取消主事务
    }

    const updated = mapOrder(getOrder(db, orderId));
    db.exec('COMMIT');
    return updated;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * 门面类：构造时绑定一个已打开的 SQLite 连接，
 * 提供与函数式接口一致的 canTransition / nextStates / transition / cancel。
 */
export class OrderStateMachine {
  constructor(db) {
    this.db = db;
  }

  canTransition(from, to) {
    return canTransition(from, to);
  }

  nextStates(state) {
    return nextStates(state);
  }

  getOrder(orderId) {
    return mapOrder(getOrder(this.db, orderId));
  }

  transition(orderId, toStatus, actorId = null, reason = null) {
    return transitionOrder(this.db, orderId, toStatus, actorId, reason);
  }

  cancel(orderId, actorId = null, reason = null) {
    return cancelOrder(this.db, orderId, actorId, reason);
  }
}

export default OrderStateMachine;

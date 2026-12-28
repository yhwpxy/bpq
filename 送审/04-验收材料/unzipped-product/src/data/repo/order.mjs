// src/data/repo/order.mjs
// 订单持久化仓储：原子库存预占、六态状态机（FR-04 / FR-05 / NFR-03）。
// 下单/取消在 SQLite 写事务内完成，保证库存、订单一致，不超卖。

import { withTx } from './tx.mjs';
import { DomainError, ErrorCode } from '../../shared/error-code.mjs';
import { ORDER_STATUS, isValidTransition } from '../../shared/constants.mjs';
import { assertIntegerCents } from '../../shared/money.mjs';
import { appendAudit } from '../../shared/audit.mjs';
import { logger } from '../../shared/logging.mjs';
import { getProduct } from './catalog.mjs';
import { randomToken } from '../../shared/crypto.mjs';

/** 生成订单号（时间戳 + 随机串，保证可读且唯一）。 */
function genOrderNo() {
  const ts = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  return `ORD-${ts}-${randomToken(6).toUpperCase()}`;
}

/**
 * 批量下单（FR-04 / NFR-03）：事务内原子预占库存，不足即明确拒绝（不静默改价）。
 * items: [{ productId, quantity }]。金额整数分合计。
 * 说明：订单归属单一卖家（取首个商品的卖家），校园二手按卖家会商。
 */
export function placeOrder(db, { buyerId, items } = {}) {
  if (!Number.isInteger(buyerId) || buyerId <= 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'buyerId 非法');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'items 不能为空');
  }
  const correlationId = logger.newCorrelationId();

  return withTx(db, (tx) => {
    let sellerId = null;
    const orderItems = [];
    let totalCents = 0;

    for (const it of items) {
      const productId = it.productId;
      const quantity = it.quantity;
      if (!Number.isInteger(productId) || productId <= 0) {
        throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'productId 非法');
      }
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'quantity 必须为正整数');
      }
      const product = getProduct(tx, productId);
      if (!product) throw new DomainError(ErrorCode.NOT_FOUND, `商品不存在：${productId}`);
      if (product.status !== 'published') {
        throw new DomainError(ErrorCode.PRODUCT_NOT_AVAILABLE, `商品不可购买：${productId}`);
      }
      if (sellerId == null) sellerId = product.sellerId;

      // 原子预占：UPDATE ... WHERE available >= quantity，影响行数为 0 即库存不足。
      const reserve = tx.prepare(
        `UPDATE inventory SET reserved = reserved + ?
         WHERE product_id = ? AND (quantity - reserved) >= ?`
      ).run(quantity, productId, quantity);
      if (reserve.changes === 0) {
        throw new DomainError(ErrorCode.STOCK_INSUFFICIENT, `库存不足：商品 ${productId}`);
      }

      const lineCents = product.priceCents * quantity;
      assertIntegerCents(lineCents, 'lineCents');
      totalCents += lineCents;
      orderItems.push({ productId, quantity, priceCents: product.priceCents });
    }

    const orderNo = genOrderNo();
    const now = Date.now();
    const info = tx.prepare(
      `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(orderNo, buyerId, sellerId, ORDER_STATUS.PENDING_PAYMENT, totalCents, now, now);
    const orderId = Number(info.lastInsertRowid);

    const insertItem = tx.prepare(
      `INSERT INTO order_items (order_id, product_id, quantity, price_cents) VALUES (?, ?, ?, ?)`
    );
    for (const oi of orderItems) {
      insertItem.run(orderId, oi.productId, oi.quantity, oi.priceCents);
    }

    appendAudit(tx, {
      actorId: buyerId, objectType: 'order', objectId: String(orderId), orderNo,
      beforeState: null, afterState: ORDER_STATUS.PENDING_PAYMENT, reason: 'place_order',
    });

    logger.logOrderPlace({
      orderNo, buyerId, items: orderItems, totalCents,
      status: ORDER_STATUS.PENDING_PAYMENT, correlationId,
    });
    logger.logOrderPlaceSuccess({ orderNo, totalCents, correlationId });

    return getOrder(tx, orderNo);
  });
}

/** 订单状态迁移（FR-05）：非法迁移返回错误码。 */
export function transitionOrder(db, orderNo, to, { actorId, reason } = {}) {
  if (!Object.values(ORDER_STATUS).includes(to)) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, `非法状态：${to}`);
  }
  return withTx(db, (tx) => {
    return transitionOrderRaw(tx, orderNo, to, { actorId, reason });
  });
}

/** 状态迁移（不自行开事务，供嵌套事务调用）。 */
export function transitionOrderRaw(db, orderNo, to, { actorId, reason } = {}) {
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND, '订单不存在');
  const from = order.status;
  if (!isValidTransition(from, to)) {
    throw new DomainError(ErrorCode.INVALID_ORDER_STATE_TRANSITION, `非法状态迁移：${from} -> ${to}`);
  }
  const now = Date.now();
  db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(to, now, order.id);

  // 取消需释放预占库存（FR-04 一致性）。
  if (to === ORDER_STATUS.CANCELLED) {
    releaseInventory(db, order.id);
  }
  if (to === ORDER_STATUS.PAID) {
    db.prepare('UPDATE orders SET paid_at = ? WHERE id = ?').run(now, order.id);
  }
  if (to === ORDER_STATUS.COMPLETED) {
    db.prepare('UPDATE orders SET completed_at = ? WHERE id = ?').run(now, order.id);
  }

  appendAudit(db, {
    actorId: actorId ?? null, objectType: 'order', objectId: String(order.id), orderNo,
    beforeState: from, afterState: to, reason: reason ?? 'state_transition',
  });
  return getOrderById(db, order.id);
}

/** 取消订单：pending_payment -> cancelled，并释放库存。 */
export function cancelOrder(db, orderNo, { actorId } = {}) {
  return transitionOrder(db, orderNo, ORDER_STATUS.CANCELLED, { actorId, reason: 'cancel_order' });
}

/** 释放某订单所有 order_items 对应的预占库存。 */
function releaseInventory(db, orderId) {
  const items = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?').all(orderId);
  for (const it of items) {
    db.prepare(
      `UPDATE inventory SET reserved = MAX(0, reserved - ?) WHERE product_id = ?`
    ).run(it.quantity, it.product_id);
  }
}

/** 按订单号取订单（含明细）。 */
export function getOrder(db, orderNo) {
  const row = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  return orderRowToView(db, row);
}

/** 按订单 ID 取订单（含明细）。 */
export function getOrderById(db, id) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  return orderRowToView(db, row);
}

function orderRowToView(db, row) {
  if (!row) return null;
  const items = db
    .prepare('SELECT product_id, quantity, price_cents FROM order_items WHERE order_id = ?')
    .all(row.id);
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
    items: items.map((i) => ({ productId: i.product_id, quantity: i.quantity, priceCents: i.price_cents })),
  };
}

/** 按买家列出订单。 */
export function listOrdersByBuyer(db, buyerId) {
  const rows = db
    .prepare('SELECT order_no FROM orders WHERE buyer_id = ? ORDER BY id DESC')
    .all(buyerId);
  return rows.map((r) => getOrder(db, r.order_no));
}

/** 按卖家列出订单。 */
export function listOrdersBySeller(db, sellerId) {
  const rows = db
    .prepare('SELECT order_no FROM orders WHERE seller_id = ? ORDER BY id DESC')
    .all(sellerId);
  return rows.map((r) => getOrder(db, r.order_no));
}

// src/data/orders.mjs
// 数据模型与持久化：购物车 / 订单 / 状态机（FR-04/05，NFR-02/03/06/07）。
// 下单/取消在 SQLite 写事务内完成，库存预占原子化，防止超卖。
// 支付/退款见 payments.mjs。金额一律整数分存储与运算（NFR-02）。
// fileScope: src/data/**

import crypto from 'node:crypto';
import { ORDER_STATUS, isValidTransition } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { mulCents, sumCents } from '../shared/money.mjs';
import { appendAudit } from '../shared/audit.mjs';
import { withTransaction } from '../shared/db.mjs';
import { StructuredLogger } from '../shared/logging.mjs';

const logger = new StructuredLogger();

/** 生成订单号。 */
export function genOrderNo() {
  const rand = crypto.randomBytes(5).toString('hex');
  return `ORD${Date.now()}${rand}`.toUpperCase();
}

function toOrderDto(row) {
  return {
    id: Number(row.id),
    orderNo: row.order_no,
    buyerId: Number(row.buyer_id),
    sellerId: Number(row.seller_id),
    status: row.status,
    totalCents: Number(row.total_cents),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    paidAt: row.paid_at ? Number(row.paid_at) : null,
    completedAt: row.completed_at ? Number(row.completed_at) : null,
  };
}

// ---------------------------------------------------------------------------
// 购物车（FR-04 前置）
// ---------------------------------------------------------------------------

export function addToCart(db, accountId, productId, quantity) {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '数量必须为正整数');
  }
  db.prepare(
    `INSERT INTO cart_items (account_id, product_id, quantity, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(account_id, product_id) DO UPDATE SET quantity = quantity + excluded.quantity`
  ).run(accountId, productId, quantity, Date.now());
}

export function setCartQuantity(db, accountId, productId, quantity) {
  if (quantity <= 0) {
    db.prepare('DELETE FROM cart_items WHERE account_id = ? AND product_id = ?').run(accountId, productId);
    return;
  }
  db.prepare('UPDATE cart_items SET quantity = ? WHERE account_id = ? AND product_id = ?')
    .run(quantity, accountId, productId);
}

export function getCart(db, accountId) {
  return db.prepare(
    `SELECT ci.product_id, ci.quantity, p.title, p.price_cents, p.status
     FROM cart_items ci JOIN products p ON p.id = ci.product_id
     WHERE ci.account_id = ? ORDER BY ci.id ASC`
  ).all(accountId).map((r) => ({
    productId: Number(r.product_id),
    quantity: Number(r.quantity),
    title: r.title,
    priceCents: Number(r.price_cents),
    status: r.status,
  }));
}

// ---------------------------------------------------------------------------
// 下单：SQLite 事务内原子预占库存（FR-04 / NFR-03 / NFR-05）
// ---------------------------------------------------------------------------

/**
 * 批量下单。items: [{ productId, quantity }]。
 * 兼容两种调用：placeOrder(db, buyerId, items, opts) 或 placeOrder(db, { buyerId, items, correlationId })。
 * 事务内校验库存余量并原子预占（reserved += quantity）；库存不足抛错并整体回滚。
 */
export function placeOrder(db, buyerIdArg, itemsArg, opts = {}) {
  let buyerId = buyerIdArg;
  let items = itemsArg;
  let correlationId = opts?.correlationId;
  if (buyerIdArg && typeof buyerIdArg === 'object' && 'buyerId' in buyerIdArg) {
    buyerId = buyerIdArg.buyerId;
    items = buyerIdArg.items;
    correlationId = buyerIdArg.correlationId ?? correlationId;
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '订单不能为空');
  }
  const cid = correlationId ?? logger.newCorrelationId();
  const orderNo = genOrderNo();

  const order = withTransaction(db, () => {
    // 预校验并计算行项目
    const lines = items.map((it) => {
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(it.productId);
      if (!product || product.status === 'off_shelf' || product.status === 'removed') {
        throw new DomainError(ErrorCode.PRODUCT_NOT_AVAILABLE, `商品 ${it.productId} 不可售`);
      }
      const qty = it.quantity;
      if (!Number.isInteger(qty) || qty <= 0) {
        throw new DomainError(ErrorCode.INVALID_ARGUMENT, '数量必须为正整数');
      }
      const inv = db.prepare('SELECT quantity, reserved FROM inventory WHERE product_id = ?').get(it.productId);
      const available = inv ? Number(inv.quantity) - Number(inv.reserved) : 0;
      if (available < qty) {
        throw new DomainError(ErrorCode.STOCK_INSUFFICIENT, `商品 ${it.productId} 库存不足`);
      }
      return { productId: Number(it.productId), quantity: qty, priceCents: Number(product.price_cents), sellerId: Number(product.seller_id) };
    });

    // 原子预占库存（条件更新，防止并发超卖）
    for (const ln of lines) {
      const info = db.prepare(
        'UPDATE inventory SET reserved = reserved + ? WHERE product_id = ? AND (quantity - reserved) >= ?'
      ).run(ln.quantity, ln.productId, ln.quantity);
      if (Number(info.changes) === 0) {
        throw new DomainError(ErrorCode.STOCK_INSUFFICIENT, `商品 ${ln.productId} 库存不足`);
      }
    }

    const totalCents = sumCents(lines.map((ln) => mulCents(ln.priceCents, ln.quantity)));
    const now = Date.now();
    const sellerId = lines[0].sellerId; // 首版校内自提，同订单视为同一卖家
    const oinfo = db.prepare(
      `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(orderNo, buyerId, sellerId, ORDER_STATUS.PENDING_PAYMENT, totalCents, now, now);
    const orderId = Number(oinfo.lastInsertRowid);

    for (const ln of lines) {
      db.prepare(
        'INSERT INTO order_items (order_id, product_id, quantity, price_cents) VALUES (?, ?, ?, ?)'
      ).run(orderId, ln.productId, ln.quantity, ln.priceCents);
    }

    appendAudit(db, {
      actorId: buyerId, objectType: 'order', objectId: orderNo, orderNo,
      beforeState: null, afterState: ORDER_STATUS.PENDING_PAYMENT, reason: '下单',
    });

    logger.logOrderPlaceSuccess({ orderNo, totalCents, correlationId: cid });
    return toOrderDto(db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId));
  });

  return order;
}

// ---------------------------------------------------------------------------
// 订单查询与状态机（FR-05）
// ---------------------------------------------------------------------------

export function getOrder(db, orderId) {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  return row ? toOrderDto(row) : null;
}

export function getOrderByNo(db, orderNo) {
  const row = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
  return row ? toOrderDto(row) : null;
}

export function getOrderItems(db, orderId) {
  return db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC').all(orderId)
    .map((r) => ({ productId: Number(r.product_id), quantity: Number(r.quantity), priceCents: Number(r.price_cents) }));
}

export function listOrdersByBuyer(db, buyerId, { limit = 100, offset = 0 } = {}) {
  return db.prepare('SELECT * FROM orders WHERE buyer_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(buyerId, Number(limit), Number(offset)).map(toOrderDto);
}

/** 校验并执行状态迁移；非法迁移返回 DomainError（FR-05）。 */
export function transitionOrder(db, orderId, to, actorId, reason = '') {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  const from = row.status;
  if (!isValidTransition(from, to)) {
    throw new DomainError(ErrorCode.INVALID_ORDER_STATE_TRANSITION, `非法状态迁移 ${from} -> ${to}`);
  }
  const now = Date.now();
  const setPaid = to === ORDER_STATUS.PAID ? `, paid_at = ${now}` : '';
  const setDone = to === ORDER_STATUS.COMPLETED ? `, completed_at = ${now}` : '';
  db.prepare(`UPDATE orders SET status = ?, updated_at = ?${setPaid}${setDone} WHERE id = ?`)
    .run(to, now, orderId);
  appendAudit(db, {
    actorId, objectType: 'order', objectId: row.order_no, orderNo: row.order_no,
    beforeState: from, afterState: to, reason: reason || '状态迁移',
  });
  return getOrder(db, orderId);
}

/** 取消订单：恢复预占库存（事务内，FR-04 / NFR-03）。 */
export function cancelOrder(db, orderId, actorId, reason = '用户取消') {
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  if (row.status !== ORDER_STATUS.PENDING_PAYMENT && row.status !== ORDER_STATUS.AFTER_SALE) {
    throw new DomainError(ErrorCode.INVALID_ORDER_STATE_TRANSITION, `当前状态 ${row.status} 不可取消`);
  }
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId);
  withTransaction(db, () => {
    for (const it of items) {
      db.prepare('UPDATE inventory SET reserved = reserved - ? WHERE product_id = ?')
        .run(it.quantity, it.product_id);
    }
    db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .run(ORDER_STATUS.CANCELLED, Date.now(), orderId);
    appendAudit(db, {
      actorId, objectType: 'order', objectId: row.order_no, orderNo: row.order_no,
      beforeState: row.status, afterState: ORDER_STATUS.CANCELLED, reason,
    });
  });
  return getOrder(db, orderId);
}

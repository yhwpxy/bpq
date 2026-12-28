// P2.T4 — 购物车与下单模块
// 覆盖 FR-04 / NFR-03 / NFR-05（第 3 波）。
// 职责：加购、批量下单、SQLite 事务内原子预占库存、库存不足明确拒绝、防超卖。
// 金额一律整数分（NFR-02）；下单/取消在 SQLite 写事务内完成（NFR-03）。
// 防超卖：条件 UPDATE（quantity - reserved >= ?）+ 检查 changes，天然原子，不依赖应用层全局锁。
// fileScope: src/cart/**

import crypto from 'node:crypto';
import { ORDER_STATUS, PRODUCT_STATUS, isValidTransition } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { mulCents, sumCents } from '../shared/money.mjs';
import { appendAudit } from '../shared/audit.mjs';
import { withTransaction } from '../shared/db.mjs';
import { StructuredLogger } from '../shared/logging.mjs';

const logger = new StructuredLogger();

// 重新导出金额工具，保持模块对外契约一致。
export { addCents, mulCents, subCents, sumCents } from '../shared/money.mjs';

/** 生成订单号（幂等、可排序）。 */
export function genOrderNo() {
  const rand = crypto.randomBytes(5).toString('hex');
  return `ORD${Date.now()}${rand}`.toUpperCase();
}

/** 订单行 -> DTO。 */
export function toOrderDto(row) {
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

/** 购物车项行 -> DTO（含行小计，整数分）。 */
export function toCartItemDto(row) {
  const qty = Number(row.quantity);
  const priceCents = Number(row.price_cents);
  return {
    productId: Number(row.product_id),
    quantity: qty,
    title: row.title,
    priceCents,
    status: row.status,
    lineTotalCents: mulCents(priceCents, qty),
  };
}

/** 商品不可售状态集合（FR-11 下架/删除后不可购买）。 */
const UNSALABLE = new Set([PRODUCT_STATUS.OFF_SHELF, PRODUCT_STATUS.REMOVED]);

/**
 * 购物车与下单服务。绑定单个 SQLite DatabaseSync 实例。
 * 所有写入走 SQLite 写事务，多连接并发下单不超卖。
 */
export class CartOrderService {
  constructor(db) {
    this.db = db;
  }

  // ---- 购物车 ----

  /** 加入购物车（幂等累加）。 */
  addToCart(accountId, productId, quantity) {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new DomainError(ErrorCode.INVALID_ARGUMENT, '数量必须为正整数');
    }
    this.db.prepare(
      `INSERT INTO cart_items (account_id, product_id, quantity, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(account_id, product_id) DO UPDATE SET quantity = quantity + excluded.quantity`
    ).run(accountId, productId, quantity, Date.now());
  }

  /** 设置购物车数量（<=0 时删除）。 */
  setCartQuantity(accountId, productId, quantity) {
    if (quantity <= 0) {
      this.db.prepare('DELETE FROM cart_items WHERE account_id = ? AND product_id = ?').run(accountId, productId);
      return;
    }
    this.db.prepare('UPDATE cart_items SET quantity = ? WHERE account_id = ? AND product_id = ?')
      .run(quantity, accountId, productId);
  }

  /** 查询购物车，返回 { itemCount, items, totalCents }。 */
  getCart(accountId) {
    const rows = this.db.prepare(
      `SELECT ci.product_id, ci.quantity, p.title, p.price_cents, p.status
       FROM cart_items ci JOIN products p ON p.id = ci.product_id
       WHERE ci.account_id = ? ORDER BY ci.id ASC`
    ).all(accountId);
    const items = rows.map(toCartItemDto);
    const totalCents = sumCents(items.map((it) => it.lineTotalCents));
    return { itemCount: items.length, items, totalCents };
  }

  // ---- 下单：事务内原子预占库存 ----

  /**
   * 批量下单。items: [{ productId, quantity }]。
   * 兼容两种调用：placeOrder(buyerId, items, opts) 或 placeOrder({ buyerId, items, correlationId })。
   * opts.clearCart（默认 true）：下单成功后清理购物车中对应商品。
   * 事务内条件更新预占库存，库存不足抛 STOCK_INSUFFICIENT 并整体回滚。
   */
  placeOrder(buyerId, items, opts = {}) {
    // 兼容对象式调用：placeOrder({ buyerId, items, correlationId })
    if (buyerId && typeof buyerId === 'object' && 'buyerId' in buyerId) {
      const call = buyerId;
      buyerId = call.buyerId;
      items = call.items;
      opts = { ...opts, correlationId: call.correlationId ?? opts.correlationId };
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new DomainError(ErrorCode.INVALID_ARGUMENT, '订单不能为空');
    }
    const clearCart = opts?.clearCart !== false;
    const orderNo = genOrderNo();
    const correlationId = opts?.correlationId ?? logger.newCorrelationId();

    const order = withTransaction(this.db, () => {
      // 预校验并计算行项目
      const lines = items.map((it) => {
        const product = this.db.prepare('SELECT * FROM products WHERE id = ?').get(it.productId);
        if (!product || UNSALABLE.has(product.status)) {
          throw new DomainError(ErrorCode.PRODUCT_NOT_AVAILABLE, `商品 ${it.productId} 不可售`);
        }
        const qty = it.quantity;
        if (!Number.isInteger(qty) || qty <= 0) {
          throw new DomainError(ErrorCode.INVALID_ARGUMENT, '数量必须为正整数');
        }
        const inv = this.db.prepare('SELECT quantity, reserved FROM inventory WHERE product_id = ?').get(it.productId);
        const available = inv ? Number(inv.quantity) - Number(inv.reserved) : 0;
        if (available < qty) {
          throw new DomainError(ErrorCode.STOCK_INSUFFICIENT, `商品 ${it.productId} 库存不足`);
        }
        return {
          productId: Number(it.productId),
          quantity: qty,
          priceCents: Number(product.price_cents),
          sellerId: Number(product.seller_id),
        };
      });

      // 原子预占：条件 UPDATE 防止并发超卖（NFR-05）。
      for (const ln of lines) {
        const info = this.db.prepare(
          'UPDATE inventory SET reserved = reserved + ? WHERE product_id = ? AND (quantity - reserved) >= ?'
        ).run(ln.quantity, ln.productId, ln.quantity);
        if (Number(info.changes) === 0) {
          throw new DomainError(ErrorCode.STOCK_INSUFFICIENT, `商品 ${ln.productId} 库存不足`);
        }
      }

      const totalCents = sumCents(lines.map((ln) => mulCents(ln.priceCents, ln.quantity)));
      const now = Date.now();
      const sellerId = lines[0].sellerId; // 首版校内自提，同订单视为同一卖家
      const oinfo = this.db.prepare(
        `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(orderNo, buyerId, sellerId, ORDER_STATUS.PENDING_PAYMENT, totalCents, now, now);
      const orderId = Number(oinfo.lastInsertRowid);

      for (const ln of lines) {
        this.db.prepare(
          'INSERT INTO order_items (order_id, product_id, quantity, price_cents) VALUES (?, ?, ?, ?)'
        ).run(orderId, ln.productId, ln.quantity, ln.priceCents);
      }

      // 下单成功后清理购物车对应商品（默认）。
      if (clearCart) {
        for (const ln of lines) {
          this.db.prepare('DELETE FROM cart_items WHERE account_id = ? AND product_id = ?')
            .run(buyerId, ln.productId);
        }
      }

      appendAudit(this.db, {
        actorId: buyerId, objectType: 'order', objectId: orderNo, orderNo,
        beforeState: null, afterState: ORDER_STATUS.PENDING_PAYMENT, reason: '下单',
      });

      logger.logOrderPlace({
        orderNo, buyerId, items: lines, totalCents,
        status: ORDER_STATUS.PENDING_PAYMENT, correlationId,
      });
      logger.logOrderPlaceSuccess({ orderNo, totalCents, correlationId });
      return toOrderDto(this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId));
    });

    return order;
  }

  // ---- 订单查询 ----

  getOrder(orderId) {
    const row = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    return row ? toOrderDto(row) : null;
  }

  getOrderByNo(orderNo) {
    const row = this.db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
    return row ? toOrderDto(row) : null;
  }

  getOrderItems(orderId) {
    return this.db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC').all(orderId)
      .map((r) => ({ productId: Number(r.product_id), quantity: Number(r.quantity), priceCents: Number(r.price_cents) }));
  }

  listOrdersByBuyer(buyerId, { limit = 100, offset = 0 } = {}) {
    return this.db.prepare('SELECT * FROM orders WHERE buyer_id = ? ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(buyerId, Number(limit), Number(offset)).map(toOrderDto);
  }

  // ---- 状态机与取消 ----

  /** 校验并执行状态迁移；非法迁移返回 DomainError（FR-05）。 */
  transitionOrder(orderId, to, actorId, reason = '') {
    const row = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!row) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
    const from = row.status;
    if (!isValidTransition(from, to)) {
      throw new DomainError(ErrorCode.INVALID_ORDER_STATE_TRANSITION, `非法状态迁移 ${from} -> ${to}`);
    }
    const now = Date.now();
    this.db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .run(to, now, orderId);
    if (to === ORDER_STATUS.PAID) {
      this.db.prepare('UPDATE orders SET paid_at = ? WHERE id = ?').run(now, orderId);
    }
    if (to === ORDER_STATUS.COMPLETED) {
      this.db.prepare('UPDATE orders SET completed_at = ? WHERE id = ?').run(now, orderId);
    }
    // 取消需释放预占库存（FR-04 一致性）。
    if (to === ORDER_STATUS.CANCELLED) {
      const items = this.db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId);
      for (const it of items) {
        this.db.prepare('UPDATE inventory SET reserved = MAX(0, reserved - ?) WHERE product_id = ?')
          .run(it.quantity, it.product_id);
      }
    }
    appendAudit(this.db, {
      actorId, objectType: 'order', objectId: row.order_no, orderNo: row.order_no,
      beforeState: from, afterState: to, reason: reason || '状态迁移',
    });
    return this.getOrder(orderId);
  }

  /** 取消订单：事务内恢复预占库存（FR-04 / NFR-03）。 */
  cancelOrder(orderId, actorId, reason = '用户取消') {
    const row = this.db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!row) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
    if (row.status !== ORDER_STATUS.PENDING_PAYMENT && row.status !== ORDER_STATUS.AFTER_SALE) {
      throw new DomainError(ErrorCode.INVALID_ORDER_STATE_TRANSITION, `当前状态 ${row.status} 不可取消`);
    }
    const items = this.db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId);
    withTransaction(this.db, () => {
      for (const it of items) {
        this.db.prepare('UPDATE inventory SET reserved = reserved - ? WHERE product_id = ?')
          .run(it.quantity, it.product_id);
      }
      this.db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
        .run(ORDER_STATUS.CANCELLED, Date.now(), orderId);
      appendAudit(this.db, {
        actorId, objectType: 'order', objectId: row.order_no, orderNo: row.order_no,
        beforeState: row.status, afterState: ORDER_STATUS.CANCELLED, reason,
      });
    });
    return this.getOrder(orderId);
  }
}

/**
 * 工厂：绑定 db 创建购物车与下单模块（类式接口）。
 * 同时提供 db-first 函数式便捷接口，便于与数据层/验收测试对齐。
 */
export function createCartOrderModule(db) {
  return new CartOrderService(db);
}

// ---- db-first 函数式便捷接口（与 src/data 函数式契约对齐） ----

/** 加入购物车：addToCart(db, accountId, productId, quantity)。 */
export function addToCart(db, accountId, productId, quantity) {
  return new CartOrderService(db).addToCart(accountId, productId, quantity);
}

/** 设置购物车数量：setCartQuantity(db, accountId, productId, quantity)。 */
export function setCartQuantity(db, accountId, productId, quantity) {
  return new CartOrderService(db).setCartQuantity(accountId, productId, quantity);
}

/** 查询购物车：getCart(db, accountId)。 */
export function getCart(db, accountId) {
  return new CartOrderService(db).getCart(accountId);
}

/** 批量下单：placeOrder(db, buyerId, items, opts) 或 placeOrder(db, { buyerId, items })。 */
export function placeOrder(db, buyerId, items, opts) {
  return new CartOrderService(db).placeOrder(buyerId, items, opts);
}

/** 按 ID 取订单：getOrder(db, orderId)。 */
export function getOrder(db, orderId) {
  return new CartOrderService(db).getOrder(orderId);
}

/** 按订单号取订单：getOrderByNo(db, orderNo)。 */
export function getOrderByNo(db, orderNo) {
  return new CartOrderService(db).getOrderByNo(orderNo);
}

/** 取订单明细：getOrderItems(db, orderId)。 */
export function getOrderItems(db, orderId) {
  return new CartOrderService(db).getOrderItems(orderId);
}

/** 按买家列订单：listOrdersByBuyer(db, buyerId, opts)。 */
export function listOrdersByBuyer(db, buyerId, opts) {
  return new CartOrderService(db).listOrdersByBuyer(buyerId, opts);
}

/** 状态迁移：transitionOrder(db, orderId, to, actorId, reason)。 */
export function transitionOrder(db, orderId, to, actorId, reason) {
  return new CartOrderService(db).transitionOrder(orderId, to, actorId, reason);
}

/** 取消订单：cancelOrder(db, orderId, actorId, reason)。 */
export function cancelOrder(db, orderId, actorId, reason) {
  return new CartOrderService(db).cancelOrder(orderId, actorId, reason);
}

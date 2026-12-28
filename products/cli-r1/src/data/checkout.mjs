/**
 * 事务下单（FR-04 / NFR-02 / NFR-03 / NFR-05）。
 *
 * 单个 `BEGIN IMMEDIATE` 写事务内完成：
 *   读取购物车（或显式 items）→ 读取 DB 当前价格与库存 → 校验上架/库存 → 逐商品条件扣减
 *   `UPDATE products SET stock = stock - ? WHERE id = ? AND status = 'on_sale' AND stock >= ?`
 *   → 任一不足整单回滚并抛 409 ORDER_INSUFFICIENT_STOCK → 按卖家拆单写 orders / order_items /
 *   payments(pending, callback_token) → 清空已下单购物车项 → 每单一条 order.created 审计。
 * 全程金额为整数分（mulCents / addCents），不使用浮点。
 */
import {
  AppError, ERROR_CODES, FULFILLMENT, FULFILLMENT_VALUES, ORDER_STATUS, PAYMENT, PAYMENT_STATUS,
  PRODUCT_STATUS, addCents, mulCents, newCallbackToken, newId, newOrderNo, nowIso, validateQuantity,
} from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { writeAudit } from './audit.mjs';
import { all, get, placeholders, run } from './sql.mjs';
import { listRows as listCartRows, removeItems as removeCartItems } from './cart.mjs';
import { insertOrder, insertOrderItem, viewFromRow } from './orders.mjs';

function normalizeRequestedItems(items) {
  if (!Array.isArray(items)) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, 'items 必须为数组', { details: { field: 'items' } });
  }
  const merged = new Map();
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, '订单项必须为对象', { details: { field: 'items' } });
    }
    const productId = String(entry.productId ?? entry.product_id ?? '').trim();
    if (!productId) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, '订单项缺少 productId', { details: { field: 'items.productId' } });
    }
    const quantity = validateQuantity(entry.quantity, { defaultValue: 1 });
    const next = (merged.get(productId) ?? 0) + quantity;
    if (next > 999) {
      throw new AppError(ERROR_CODES.CART_INVALID_QUANTITY, '同一商品购买数量不能超过 999', {
        details: { field: 'quantity', productId, max: 999 },
      });
    }
    merged.set(productId, next);
  }
  return [...merged.entries()].map(([productId, quantity]) => ({ productId, quantity }));
}

function firstImageUrl(db, productId) {
  const row = get(
    db,
    'SELECT file_name FROM product_images WHERE product_id = ? ORDER BY sort_order ASC, id ASC LIMIT 1',
    productId,
  );
  return row?.file_name ? `/uploads/${row.file_name}` : null;
}

function allocateOrderNo(db, now) {
  const date = new Date(now);
  let orderNo = newOrderNo(Number.isFinite(date.getTime()) ? date : new Date());
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (!get(db, 'SELECT 1 AS ok FROM orders WHERE order_no = ?', orderNo)) return orderNo;
    orderNo = newOrderNo(Number.isFinite(date.getTime()) ? date : new Date());
  }
  return orderNo; // 极小概率：交给 UNIQUE 约束兜底并回滚
}

/**
 * 创建订单（按卖家拆单，同一事务全成或全败）。
 * @param {{ buyerId?: string, buyer_id?: string, items?: Array<{ productId: string, quantity?: number }>,
 *   fulfillment?: string, requestId?: string | null, ip?: string | null, now?: string,
 *   clearCart?: boolean }} input
 */
export function createOrders(db, input = {}) {
  const buyerId = input.buyerId ?? input.buyer_id;
  if (!buyerId) throw new TypeError('createOrders 需要 buyerId');
  const now = input.now ?? nowIso();
  const fulfillment = input.fulfillment === undefined || input.fulfillment === null || String(input.fulfillment).trim() === ''
    ? FULFILLMENT.CAMPUS_PICKUP
    : String(input.fulfillment).trim();
  if (!FULFILLMENT_VALUES.includes(fulfillment)) {
    throw new AppError(ERROR_CODES.ORDER_FULFILLMENT_UNSUPPORTED, '首版仅支持校内自提（campus_pickup）', {
      details: { field: 'fulfillment', allowed: [...FULFILLMENT_VALUES] },
    });
  }
  const clearCart = input.clearCart !== false;
  const requestId = input.requestId ?? null;
  const ip = input.ip ?? null;

  return withWriteTransaction(db, (tx) => {
    const buyer = get(tx, 'SELECT id, role FROM users WHERE id = ?', buyerId);
    if (!buyer) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, '买家账号不存在', { details: { field: 'buyerId' } });
    }

    let requested;
    if (input.items === undefined || input.items === null) {
      const cartRows = listCartRows(tx, buyerId);
      if (cartRows.length === 0) throw new AppError(ERROR_CODES.CART_EMPTY, '购物车为空，无法下单');
      requested = cartRows.map((row) => ({ productId: row.product_id, quantity: row.quantity }));
    } else {
      requested = normalizeRequestedItems(input.items);
      if (requested.length === 0) throw new AppError(ERROR_CODES.ORDER_EMPTY, '订单商品不能为空');
    }

    // 1) 读取 DB 当前价格/库存，分组并收集全部库存不足项
    const ids = requested.map((item) => item.productId);
    const productRows = all(
      tx,
      `SELECT p.*, u.name AS seller_name FROM products p JOIN users u ON u.id = p.seller_id
       WHERE p.id IN (${placeholders(ids.length)})`,
      ...ids,
    );
    const productById = new Map(productRows.map((row) => [row.id, row]));
    const shortages = [];
    const sellerGroups = new Map();
    for (const item of requested) {
      const product = productById.get(item.productId);
      const onSale = product && product.status === PRODUCT_STATUS.ON_SALE;
      const available = onSale ? product.stock : 0;
      if (!onSale || available < item.quantity) {
        shortages.push({ productId: item.productId, requested: item.quantity, available });
        continue;
      }
      let group = sellerGroups.get(product.seller_id);
      if (!group) {
        group = { sellerId: product.seller_id, items: [] };
        sellerGroups.set(product.seller_id, group);
      }
      group.items.push({ product, productId: product.id, quantity: item.quantity });
    }
    if (shortages.length > 0) {
      throw new AppError(ERROR_CODES.ORDER_INSUFFICIENT_STOCK, '库存不足，下单已拒绝', { details: { shortages } });
    }

    // 2) 条件扣减库存：任一失败抛错 → withWriteTransaction 回滚全部扣减
    for (const item of requested) {
      const result = run(
        tx,
        `UPDATE products SET stock = stock - ?, updated_at = ?
         WHERE id = ? AND status = 'on_sale' AND stock >= ?`,
        item.quantity, now, item.productId, item.quantity,
      );
      if (result.changes !== 1) {
        const current = get(tx, 'SELECT stock, status FROM products WHERE id = ?', item.productId);
        const available = current && current.status === PRODUCT_STATUS.ON_SALE ? current.stock : 0;
        throw new AppError(ERROR_CODES.ORDER_INSUFFICIENT_STOCK, '库存不足，下单已拒绝', {
          details: { shortages: [{ productId: item.productId, requested: item.quantity, available }] },
        });
      }
    }

    // 3) 按卖家拆单：orders / order_items / payments / audit
    const orders = [];
    let grandTotalCents = 0;
    for (const group of sellerGroups.values()) {
      let itemsTotalCents = 0;
      let itemCount = 0;
      for (const line of group.items) {
        line.subtotalCents = mulCents(line.product.price_cents, line.quantity);
        line.imageUrl = firstImageUrl(tx, line.productId);
        itemsTotalCents = addCents(itemsTotalCents, line.subtotalCents);
        itemCount += line.quantity;
      }
      const orderId = newId('ord');
      const orderNo = allocateOrderNo(tx, now);
      const pickupCampus = group.items[0].product.campus ?? null;
      const orderRow = insertOrder(tx, {
        id: orderId,
        orderNo,
        buyerId,
        sellerId: group.sellerId,
        status: ORDER_STATUS.PENDING_PAYMENT,
        fulfillment,
        itemsTotalCents,
        totalCents: itemsTotalCents,
        pickupCampus,
        itemCount,
        createdAt: now,
        updatedAt: now,
      });
      for (const line of group.items) {
        insertOrderItem(tx, {
          orderId,
          productId: line.productId,
          sellerId: group.sellerId,
          titleSnapshot: line.product.title,
          imageSnapshot: line.imageUrl,
          unitPriceCents: line.product.price_cents,
          quantity: line.quantity,
          subtotalCents: line.subtotalCents,
          campusSnapshot: line.product.campus ?? null,
          createdAt: now,
        });
      }
      run(
        tx,
        `INSERT INTO payments (id, order_id, order_no, provider, provider_transaction_id, amount_cents, status,
           callback_token, created_at, updated_at, paid_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL)`,
        newId('pay'), orderId, orderNo, PAYMENT.PROVIDER_SANDBOX, itemsTotalCents,
        PAYMENT_STATUS.PENDING, newCallbackToken(), now, now,
      );
      writeAudit(tx, {
        actorId: buyerId,
        actorRole: buyer.role,
        action: 'order.created',
        objectType: 'order',
        objectId: orderId,
        orderNo,
        beforeState: null,
        afterState: {
          status: ORDER_STATUS.PENDING_PAYMENT,
          totalCents: itemsTotalCents,
          itemCount,
          items: group.items.map((line) => ({
            productId: line.productId, quantity: line.quantity,
            unitPriceCents: line.product.price_cents, subtotalCents: line.subtotalCents,
          })),
        },
        ip,
        createdAt: now,
      });
      orders.push(viewFromRow(tx, orderRow));
      grandTotalCents = addCents(grandTotalCents, itemsTotalCents);
    }

    // 4) 清空已下单的购物车项（同一事务）
    if (clearCart) removeCartItems(tx, buyerId, ids);

    return {
      orders,
      orderIds: orders.map((order) => order.id),
      order: orders.length === 1 ? orders[0] : null,
      totalCents: grandTotalCents,
      requestId,
    };
  });
}

export const checkout = Object.freeze({ createOrders });
export default checkout;

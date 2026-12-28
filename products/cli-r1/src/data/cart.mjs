/**
 * cart_items 仓储（FR-04 / NFR-07）：购物车持久化在 SQLite，绝对数量 upsert，主键 (user_id, product_id)。
 * 结算金额一律用 shared/money.mjs 的整数分运算（mulCents / addCents），不出现浮点。
 */
import {
  AppError, ERROR_CODES, PRODUCT_STATUS, addCents, mulCents, nowIso, validateQuantity,
} from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { all, get, placeholders, run } from './sql.mjs';

const CART_SELECT = `
  SELECT c.user_id, c.product_id, c.quantity, c.added_at, c.updated_at,
         p.title, p.price_cents, p.stock, p.status, p.seller_id, p.campus,
         u.name AS seller_name,
         (SELECT pi.file_name FROM product_images pi WHERE pi.product_id = p.id
           ORDER BY pi.sort_order ASC, pi.id ASC LIMIT 1) AS image_file_name
  FROM cart_items c
  JOIN products p ON p.id = c.product_id
  JOIN users u ON u.id = p.seller_id`;

/** 购物车原始行（联表商品/卖家/首图），按加入时间升序。 */
export function listRows(db, userId) {
  return all(db, `${CART_SELECT} WHERE c.user_id = ? ORDER BY c.added_at ASC, c.product_id ASC`, userId);
}

export function getItem(db, userId, productId) {
  return get(db, 'SELECT * FROM cart_items WHERE user_id = ? AND product_id = ?', userId, productId);
}

/** 购物车行 → API 视图项（含整数分小计与可购买标记）。 */
export function cartRowToView(row) {
  const subtotalCents = mulCents(row.price_cents, row.quantity);
  return {
    productId: row.product_id,
    title: row.title,
    priceCents: row.price_cents,
    quantity: row.quantity,
    stock: row.stock,
    subtotalCents,
    sellerId: row.seller_id,
    sellerName: row.seller_name,
    campus: row.campus,
    imageUrl: row.image_file_name ? `/uploads/${row.image_file_name}` : null,
    available: row.status === PRODUCT_STATUS.ON_SALE && row.stock >= row.quantity,
    status: row.status,
    addedAt: row.added_at,
    updatedAt: row.updated_at,
  };
}

/** `GET /api/cart` 形状：{ items, totalCents, count }。 */
export function list(db, userId) {
  const items = listRows(db, userId).map(cartRowToView);
  const totalCents = items.reduce((sum, item) => addCents(sum, item.subtotalCents), 0);
  const count = items.reduce((sum, item) => sum + item.quantity, 0);
  return { items, totalCents, count };
}

function assertPurchasable(product, quantity) {
  if (!product) {
    throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, '商品不存在', { details: { productId: null } });
  }
  if (product.status !== PRODUCT_STATUS.ON_SALE) {
    throw new AppError(ERROR_CODES.PRODUCT_NOT_AVAILABLE, '商品未上架或已下架', { details: { productId: product.id, status: product.status } });
  }
  if (product.stock < quantity) {
    throw new AppError(ERROR_CODES.ORDER_INSUFFICIENT_STOCK, '库存不足', {
      details: { shortages: [{ productId: product.id, requested: quantity, available: product.stock }] },
    });
  }
}

/**
 * 加购 / 修改数量（绝对数量 upsert）。商品必须 on_sale 且库存充足；数量 1-999。
 * @param {{ userId: string, productId: string, quantity?: number, now?: string }} input
 * @returns {{ items: object[], totalCents: number, count: number }}
 */
export function upsertItem(db, input = {}) {
  const userId = input.userId ?? input.user_id;
  const productId = input.productId ?? input.product_id;
  if (!userId) throw new TypeError('upsertItem 需要 userId');
  if (!productId) throw new AppError(ERROR_CODES.VALIDATION_ERROR, '缺少 productId', { details: { field: 'productId' } });
  const quantity = validateQuantity(input.quantity, { defaultValue: 1 });
  const now = input.now ?? nowIso();
  return withWriteTransaction(db, (tx) => {
    const product = get(tx, 'SELECT * FROM products WHERE id = ?', productId);
    assertPurchasable(product, quantity);
    run(
      tx,
      `INSERT INTO cart_items (user_id, product_id, quantity, added_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, product_id) DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at`,
      userId, productId, quantity, now, now,
    );
    return list(tx, userId);
  });
}

/** 修改已存在购物车项的数量（不存在 → CART_ITEM_NOT_FOUND）。 */
export function updateItemQuantity(db, input = {}) {
  const userId = input.userId ?? input.user_id;
  const productId = input.productId ?? input.product_id;
  const quantity = validateQuantity(input.quantity);
  const existing = getItem(db, userId, productId);
  if (!existing) {
    throw new AppError(ERROR_CODES.CART_ITEM_NOT_FOUND, '购物车中不存在该商品', { details: { productId } });
  }
  return upsertItem(db, { userId, productId, quantity, now: input.now });
}

/** 移除单个购物车项，返回是否删除。 */
export function removeItem(db, userId, productId) {
  return run(db, 'DELETE FROM cart_items WHERE user_id = ? AND product_id = ?', userId, productId).changes === 1;
}

/** 批量移除已下单的购物车项（下单事务内调用）。 */
export function removeItems(db, userId, productIds) {
  const ids = [...new Set(productIds)].filter(Boolean);
  if (ids.length === 0) return 0;
  const result = run(
    db,
    `DELETE FROM cart_items WHERE user_id = ? AND product_id IN (${placeholders(ids.length)})`,
    userId, ...ids,
  );
  return Number(result.changes ?? 0);
}

/** 清空购物车。 */
export function clear(db, userId) {
  return Number(run(db, 'DELETE FROM cart_items WHERE user_id = ?', userId).changes ?? 0);
}

/** 购物车商品总件数（测试/角标用）。 */
export function countItems(db, userId) {
  const row = get(db, 'SELECT COALESCE(SUM(quantity), 0) AS count FROM cart_items WHERE user_id = ?', userId);
  return Number(row?.count ?? 0);
}

export const cart = Object.freeze({
  list, listRows, getItem, cartRowToView, upsertItem, updateItemQuantity, removeItem, removeItems, clear, countItems,
});

export default cart;

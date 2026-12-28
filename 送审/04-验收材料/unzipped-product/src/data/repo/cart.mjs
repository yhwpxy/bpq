// src/data/repo/cart.mjs
// 购物车持久化仓储（FR-04）。购物车状态持久化到 SQLite，重启可恢复（NFR-07）。

import { withTx } from './tx.mjs';
import { DomainError, ErrorCode } from '../../shared/error-code.mjs';
import { getProduct } from './catalog.mjs';

/** 加入购物车：数量累加，幂等（同一账号同一商品唯一行）。 */
export function addCartItem(db, accountId, productId, quantity = 1) {
  if (!Number.isInteger(accountId) || accountId <= 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'accountId 非法');
  }
  if (!Number.isInteger(productId) || productId <= 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'productId 非法');
  }
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'quantity 必须为正整数');
  }
  return withTx(db, (tx) => {
    const product = getProduct(tx, productId);
    if (!product) throw new DomainError(ErrorCode.NOT_FOUND, '商品不存在');
    const now = Date.now();
    tx.prepare(
      `INSERT INTO cart_items (account_id, product_id, quantity, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(account_id, product_id) DO UPDATE SET quantity = quantity + excluded.quantity`
    ).run(accountId, productId, quantity, now);
    return getCart(tx, accountId);
  });
}

/** 设置购物车项数量（覆盖为指定值，0 或负数则删除）。 */
export function setCartItemQuantity(db, accountId, productId, quantity) {
  if (!Number.isInteger(quantity)) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'quantity 必须为整数');
  }
  return withTx(db, (tx) => {
    if (quantity <= 0) {
      tx.prepare('DELETE FROM cart_items WHERE account_id = ? AND product_id = ?').run(accountId, productId);
    } else {
      tx.prepare('UPDATE cart_items SET quantity = ? WHERE account_id = ? AND product_id = ?')
        .run(quantity, accountId, productId);
    }
    return getCart(tx, accountId);
  });
}

/** 删除购物车项。 */
export function removeCartItem(db, accountId, productId) {
  db.prepare('DELETE FROM cart_items WHERE account_id = ? AND product_id = ?').run(accountId, productId);
  return getCart(db, accountId);
}

/** 清空购物车。 */
export function clearCart(db, accountId) {
  db.prepare('DELETE FROM cart_items WHERE account_id = ?').run(accountId);
}

/** 获取购物车（含商品详情与整数分小计）。 */
export function getCart(db, accountId) {
  const rows = db
    .prepare('SELECT product_id, quantity FROM cart_items WHERE account_id = ? ORDER BY id ASC')
    .all(accountId);
  const items = [];
  let totalCents = 0;
  for (const r of rows) {
    const product = getProduct(db, r.product_id);
    if (!product) continue;
    const lineCents = product.priceCents * r.quantity;
    items.push({ product, quantity: r.quantity, lineCents });
    totalCents += lineCents;
  }
  return { accountId, items, totalCents };
}

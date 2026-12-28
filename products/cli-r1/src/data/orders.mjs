/**
 * orders / order_items 仓储与订单状态动作（FR-05 / NFR-03 / NFR-07）。
 * 取消订单在同一 BEGIN IMMEDIATE 写事务内完成：条件更新状态（WHERE status = 'pending_payment'）+ 回补库存 + 审计。
 */
import {
  AppError, ERROR_CODES, ORDER_ACTIONS, actorCanPerform, allowedActions, assertAction,
  newId, nowIso,
} from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { writeAudit } from './audit.mjs';
import { all, get, placeholders, run } from './sql.mjs';
import { orderItemRowToView, orderRowToView } from './mappers.mjs';

const ACTION_TIMESTAMP_COLUMN = Object.freeze({
  [ORDER_ACTIONS.PAY_SUCCESS]: 'paid_at',
  [ORDER_ACTIONS.CANCEL]: 'cancelled_at',
  [ORDER_ACTIONS.START_DELIVERY]: 'delivery_started_at',
  [ORDER_ACTIONS.CONFIRM_RECEIPT]: 'completed_at',
  [ORDER_ACTIONS.OPEN_AFTER_SALE]: 'after_sale_at',
  [ORDER_ACTIONS.CLOSE_AFTER_SALE]: 'completed_at',
  [ORDER_ACTIONS.REFUND_CLOSED]: 'cancelled_at',
});

const ACTION_AUDIT = Object.freeze({
  [ORDER_ACTIONS.CANCEL]: 'order.cancelled',
  [ORDER_ACTIONS.PAY_SUCCESS]: 'payment.succeeded',
  [ORDER_ACTIONS.REFUND_CLOSED]: 'refund.succeeded',
});

function groupItems(rows) {
  const map = new Map();
  for (const row of rows) {
    const list = map.get(row.order_id);
    if (list) list.push(row);
    else map.set(row.order_id, [row]);
  }
  return map;
}

export function findById(db, id) {
  return get(db, 'SELECT * FROM orders WHERE id = ?', id);
}

export function findByOrderNo(db, orderNo) {
  return get(db, 'SELECT * FROM orders WHERE order_no = ?', orderNo);
}

/** 按订单 id 或订单号查询（id 精确优先）。 */
export function findByIdOrNo(db, idOrNo) {
  return get(db, 'SELECT * FROM orders WHERE id = ? OR order_no = ? ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END LIMIT 1',
    idOrNo, idOrNo, idOrNo);
}

export function listItems(db, orderId) {
  return all(db, 'SELECT * FROM order_items WHERE order_id = ? ORDER BY rowid ASC', orderId);
}

export function itemsByOrderIds(db, orderIds) {
  const ids = [...new Set(orderIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  const rows = all(
    db,
    `SELECT * FROM order_items WHERE order_id IN (${placeholders(ids.length)}) ORDER BY rowid ASC`,
    ...ids,
  );
  return groupItems(rows);
}

/** orders 行 → 契约订单对象（含 items 与 actions）。 */
export function viewFromRow(db, row) {
  if (!row) return null;
  return orderRowToView(row, listItems(db, row.id));
}

export function loadView(db, orderId) {
  return viewFromRow(db, findById(db, orderId));
}

/** 批量行 → 订单视图（一次查询明细）。 */
export function loadViews(db, rows) {
  if (!rows || rows.length === 0) return [];
  const grouped = itemsByOrderIds(db, rows.map((row) => row.id));
  return rows.map((row) => orderRowToView(row, grouped.get(row.id) ?? []));
}

/**
 * 列出某用户作为买家/卖家的订单（created_at 倒序）。role: 'buyer' | 'seller' | 'all'。
 */
export function listForUser(db, { userId, role = 'buyer', status = null, limit = null } = {}) {
  const where = [];
  const params = [];
  if (role === 'seller') { where.push('seller_id = ?'); params.push(userId); }
  else if (role === 'all') { where.push('(buyer_id = ? OR seller_id = ?)'); params.push(userId, userId); }
  else { where.push('buyer_id = ?'); params.push(userId); }
  if (status) { where.push('status = ?'); params.push(status); }
  let sql = `SELECT * FROM orders WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC`;
  if (Number.isSafeInteger(limit) && limit > 0) { sql += ' LIMIT ?'; params.push(Math.min(limit, 500)); }
  return loadViews(db, all(db, sql, ...params));
}

/** 插入订单行（底层，供 checkout 使用；输入为 camelCase 或 snake_case）。 */
export function insertOrder(db, order = {}) {
  const pick = (camel, snake) => (order[camel] !== undefined ? order[camel] : order[snake]);
  const id = pick('id', 'id') ?? newId('ord');
  const now = pick('createdAt', 'created_at') ?? nowIso();
  const itemsTotalCents = pick('itemsTotalCents', 'items_total_cents');
  const totalCents = pick('totalCents', 'total_cents') ?? itemsTotalCents;
  run(
    db,
    `INSERT INTO orders (id, order_no, buyer_id, seller_id, status, fulfillment, items_total_cents, total_cents,
       pickup_campus, item_count, created_at, updated_at, paid_at, delivery_started_at, completed_at, after_sale_at, cancelled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, pick('orderNo', 'order_no'), pick('buyerId', 'buyer_id'), pick('sellerId', 'seller_id'),
    pick('status', 'status') ?? 'pending_payment', pick('fulfillment', 'fulfillment') ?? 'campus_pickup',
    itemsTotalCents, totalCents, pick('pickupCampus', 'pickup_campus') ?? null, pick('itemCount', 'item_count') ?? 0,
    now, pick('updatedAt', 'updated_at') ?? now, pick('paidAt', 'paid_at') ?? null,
    pick('deliveryStartedAt', 'delivery_started_at') ?? null, pick('completedAt', 'completed_at') ?? null,
    pick('afterSaleAt', 'after_sale_at') ?? null, pick('cancelledAt', 'cancelled_at') ?? null,
  );
  return findById(db, id);
}

/** 插入订单明细行（底层，供 checkout 使用）；subtotal_cents 由 DB CHECK 校验 = unit_price_cents * quantity。 */
export function insertOrderItem(db, item = {}) {
  const pick = (camel, snake) => (item[camel] !== undefined ? item[camel] : item[snake]);
  const id = pick('id', 'id') ?? newId('oit');
  run(
    db,
    `INSERT INTO order_items (id, order_id, product_id, seller_id, title_snapshot, image_snapshot,
       unit_price_cents, quantity, subtotal_cents, campus_snapshot, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, pick('orderId', 'order_id'), pick('productId', 'product_id'), pick('sellerId', 'seller_id'),
    pick('titleSnapshot', 'title_snapshot'), pick('imageSnapshot', 'image_snapshot') ?? null,
    pick('unitPriceCents', 'unit_price_cents'), pick('quantity', 'quantity'), pick('subtotalCents', 'subtotal_cents'),
    pick('campusSnapshot', 'campus_snapshot') ?? null, pick('createdAt', 'created_at') ?? nowIso(),
  );
  return get(db, 'SELECT * FROM order_items WHERE id = ?', id);
}

/** 允许的操作方校验（buyer/seller 必须是订单参与者；admin 仅限 ORDER_ACTION_ACTORS 允许的动作）。 */
function assertActor(order, action, actorId, actorRole) {
  const forbidden = (requiredPermission = 'order.participant') => new AppError(
    ERROR_CODES.FORBIDDEN,
    '无权对该订单执行此操作',
    { details: { audit: true, requiredPermission } },
  );
  let role = actorRole ?? null;
  if (!role) {
    if (actorId && actorId === order.buyer_id) role = 'buyer';
    else if (actorId && actorId === order.seller_id) role = 'seller';
    else if (!actorId) role = 'system';
    else throw forbidden('order.participant');
  }
  if (role === 'buyer' && actorId !== order.buyer_id) throw forbidden('order.participant');
  if (role === 'seller' && actorId !== order.seller_id) throw forbidden('order.participant');
  if (!['buyer', 'seller', 'admin', 'system'].includes(role)) throw forbidden('order.action');
  if (!actorCanPerform(action, role)) throw forbidden('order.action');
  return role;
}

/** 校验并返回 action 对应的合法迁移（不合法抛 ORDER_INVALID_TRANSITION）。 */
export function assertOrderAction(status, action) {
  if (!Object.values(ORDER_ACTIONS).includes(action)) {
    throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, `未知的订单动作：${String(action)}`, {
      details: { action, allowedActions: allowedActions(status) },
    });
  }
  return assertAction(status, action);
}

/**
 * 执行订单状态动作（单个写事务）。
 * cancel 同事务回补库存；pay_success / refund_closed 仅供系统内部使用（HTTP 传入会被权限层 403）。
 * @param {{ orderId?: string, idOrNo?: string, action: string, actorId?: string | null, actorRole?: string,
 *   reason?: string | null, ip?: string | null, now?: string }} input
 * @returns {{ order: object, orderId: string, orderNo: string, action: string, from: string, to: string,
 *   actorId: string | null, actorRole: string, auditAction: string, auditId: number, items: object[] }}
 */
export function applyOrderAction(db, input = {}) {
  const now = input.now ?? nowIso();
  const key = input.orderId ?? input.idOrNo ?? input.orderNo;
  if (!key) throw new TypeError('applyOrderAction 需要 orderId');
  const action = input.action;
  const actorId = input.actorId ?? null;

  return withWriteTransaction(db, (tx) => {
    const order = findByIdOrNo(tx, key);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: key } });
    const actorRole = assertActor(order, action, actorId, input.actorRole);
    const { from, to } = assertOrderAction(order.status, action);
    const column = ACTION_TIMESTAMP_COLUMN[action];
    const result = run(
      tx,
      `UPDATE orders SET status = ?, updated_at = ?, ${column} = ? WHERE id = ? AND status = ?`,
      to, now, now, order.id, from,
    );
    if (result.changes !== 1) {
      throw new AppError(ERROR_CODES.ORDER_INVALID_TRANSITION, '订单状态已变化，请刷新后重试', {
        details: { orderId: order.id, from, to },
      });
    }
    const items = listItems(tx, order.id);
    if (action === ORDER_ACTIONS.CANCEL) {
      for (const item of items) {
        run(tx, 'UPDATE products SET stock = stock + ?, updated_at = ? WHERE id = ?', item.quantity, now, item.product_id);
      }
    }
    const auditAction = ACTION_AUDIT[action] ?? 'order.status_changed';
    const audit = writeAudit(tx, {
      actorId,
      actorRole,
      action: auditAction,
      objectType: 'order',
      objectId: order.id,
      orderNo: order.order_no,
      beforeState: { status: from },
      afterState: { status: to, ...(action === ORDER_ACTIONS.CANCEL ? { restocked: true } : {}) },
      reason: input.reason ?? null,
      ip: input.ip ?? null,
      createdAt: now,
    });
    return {
      order: viewFromRow(tx, findById(tx, order.id)),
      orderId: order.id,
      orderNo: order.order_no,
      action,
      from,
      to,
      actorId,
      actorRole,
      auditAction,
      auditId: audit.id,
      items: items.map(orderItemRowToView),
    };
  });
}

export const orders = Object.freeze({
  findById, findByOrderNo, findByIdOrNo, listItems, itemsByOrderIds, viewFromRow, loadView, loadViews,
  listForUser, insertOrder, insertOrderItem, applyOrderAction, assertOrderAction,
});

export default orders;

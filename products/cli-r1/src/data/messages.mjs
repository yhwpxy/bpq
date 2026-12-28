/**
 * order_messages 仓储（FR-08）：订单内消息，任何查询必须带 order_id 并先做参与者校验（买家/卖家，admin 也拒绝）。
 */
import { AppError, ERROR_CODES, MESSAGE, newId, nowIso } from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { all, get, run } from './sql.mjs';
import { messageRowToView } from './mappers.mjs';
import { findByIdOrNo as findOrderByIdOrNo } from './orders.mjs';

/** 列出订单消息（调用方必须已完成参与者校验；仅按 order_id 过滤）。 */
export function listMessages(db, orderId) {
  return all(db, 'SELECT * FROM order_messages WHERE order_id = ? ORDER BY created_at ASC, rowid ASC', orderId)
    .map(messageRowToView);
}

function assertParticipant(order, userId) {
  if (userId === order.buyer_id) return 'buyer';
  if (userId === order.seller_id) return 'seller';
  throw new AppError(ERROR_CODES.FORBIDDEN, '仅订单买家或卖家可访问订单消息', {
    details: { audit: true, requiredPermission: 'order.participant' },
  });
}

/** 参与者读取消息：先校验订单存在与参与者身份，再按 order_id 查询。 */
export function listMessagesForParticipant(db, { orderId, userId }) {
  const order = findOrderByIdOrNo(db, orderId);
  if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId } });
  assertParticipant(order, userId);
  return listMessages(db, order.id);
}

/**
 * 发送订单消息（买家/卖家，长度 1-1000）。
 * @param {{ orderId?: string, senderId?: string, body: string, now?: string }} input
 */
export function createMessage(db, input = {}) {
  const orderKey = input.orderId ?? input.order_id;
  const senderId = input.senderId ?? input.sender_id;
  if (!orderKey || !senderId) throw new TypeError('createMessage 需要 orderId 与 senderId');
  const rawBody = input.body;
  if (typeof rawBody !== 'string' || rawBody.trim().length === 0) {
    throw new AppError(ERROR_CODES.MESSAGE_EMPTY, '消息内容不能为空', { details: { field: 'body' } });
  }
  if (rawBody.length > MESSAGE.MAX_LENGTH) {
    throw new AppError(ERROR_CODES.MESSAGE_TOO_LONG, `消息内容不能超过 ${MESSAGE.MAX_LENGTH} 字`, {
      details: { field: 'body', max: MESSAGE.MAX_LENGTH },
    });
  }
  const now = input.now ?? nowIso();

  return withWriteTransaction(db, (tx) => {
    const order = findOrderByIdOrNo(tx, orderKey);
    if (!order) throw new AppError(ERROR_CODES.ORDER_NOT_FOUND, '订单不存在', { details: { orderId: orderKey } });
    const senderRole = assertParticipant(order, senderId);
    const id = newId('msg');
    run(
      tx,
      'INSERT INTO order_messages (id, order_id, sender_id, sender_role, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id, order.id, senderId, senderRole, rawBody, now,
    );
    return messageRowToView(get(tx, 'SELECT * FROM order_messages WHERE id = ?', id));
  });
}

export const messages = Object.freeze({
  listMessages, listMessagesForParticipant, createMessage,
});

export default messages;

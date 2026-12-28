// src/notice/p2-t7-impl.mjs
// 站内消息与通知模块（P2.T7，覆盖 FR-08）。
// 买卖双方可在订单内发起站内消息会商，消息按订单隔离且不得跨订单可见。
// 附加：交易提醒（通知）按接收方隔离、按 dedupeKey 幂等去重、已读回执。
// 全部状态持久化到 node:sqlite；启动时由 migrateNotice 执行幂等迁移。
// fileScope: src/notice/**

import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { withTransaction } from '../shared/db.mjs';

/** 通知类型（交易提醒）。 */
export const NOTICE_TYPE = Object.freeze({
  MESSAGE: 'message',
  ORDER_PAID: 'order_paid',
  ORDER_DELIVERED: 'order_delivered',
  ORDER_COMPLETED: 'order_completed',
  ORDER_CANCELLED: 'order_cancelled',
  REFUND: 'refund',
  SYSTEM: 'system',
});

const MAX_MESSAGE_LENGTH = 2000;

// ---------------------------------------------------------------------------
// 幂等 schema 迁移（NFR-07）
// ---------------------------------------------------------------------------

/**
 * 幂等迁移：创建 order_messages / notifications 两张表及必要索引。
 * 可安全重复调用；不依赖全局 schema 版本号。
 */
export function migrateNotice(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS order_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      client_token TEXT,
      read_at INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER,
      recipient_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      dedupe_key TEXT,
      read_at INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (recipient_id) REFERENCES accounts(id)
    );
  `);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_order_messages_client_token ON order_messages(client_token) WHERE client_token IS NOT NULL');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe_key ON notifications(dedupe_key) WHERE dedupe_key IS NOT NULL');
  db.exec('CREATE INDEX IF NOT EXISTS idx_order_messages_order ON order_messages(order_id, id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON notifications(recipient_id, read_at, id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_order ON notifications(order_id)');
  return db;
}

// ---------------------------------------------------------------------------
// DTO
// ---------------------------------------------------------------------------

function toMessageDto(row) {
  return {
    id: Number(row.id),
    orderId: Number(row.order_id),
    senderId: Number(row.sender_id),
    content: row.content,
    clientToken: row.client_token ?? null,
    readAt: row.read_at != null ? Number(row.read_at) : null,
    createdAt: Number(row.created_at),
  };
}

function toNotificationDto(row) {
  return {
    id: Number(row.id),
    orderId: row.order_id != null ? Number(row.order_id) : null,
    recipientId: Number(row.recipient_id),
    type: row.type,
    title: row.title,
    body: row.body ?? null,
    dedupeKey: row.dedupe_key ?? null,
    readAt: row.read_at != null ? Number(row.read_at) : null,
    createdAt: Number(row.created_at),
  };
}

// ---------------------------------------------------------------------------
// 订单内消息（FR-08）
// ---------------------------------------------------------------------------

/** 校验账号是否为订单参与方（买方或卖方），返回订单行；否则抛 FORBIDDEN。 */
function requireOrderParticipant(db, orderId, accountId) {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw new DomainError(ErrorCode.ORDER_NOT_FOUND);
  const a = Number(accountId);
  if (Number(order.buyer_id) !== a && Number(order.seller_id) !== a) {
    throw new DomainError(ErrorCode.FORBIDDEN, '仅买卖双方可访问该订单消息');
  }
  return order;
}

/**
 * 在订单内发送站内消息（幂等：同 clientToken 不重复落库）。
 * 仅买卖双方可发；发送成功后自动向对方生成一条交易提醒。
 */
export function sendOrderMessage(db, { orderId, senderId, content, clientToken }) {
  if (content == null || String(content).trim().length === 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '消息内容不能为空');
  }
  const text = String(content);
  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '消息内容过长');
  }
  const order = requireOrderParticipant(db, orderId, senderId);

  // 幂等：同 clientToken 直接返回已存在消息
  if (clientToken != null && String(clientToken).length > 0) {
    const existing = db.prepare('SELECT * FROM order_messages WHERE client_token = ?').get(String(clientToken));
    if (existing) return toMessageDto(existing);
  }

  const recipientId = Number(order.buyer_id) === Number(senderId)
    ? Number(order.seller_id)
    : Number(order.buyer_id);

  return withTransaction(db, () => {
    const now = Date.now();
    const info = db.prepare(
      'INSERT INTO order_messages (order_id, sender_id, content, client_token, read_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(orderId, senderId, text, clientToken != null ? String(clientToken) : null, null, now);
    const messageId = Number(info.lastInsertRowid);

    // 交易提醒：向对方推送（幂等 dedupeKey 绑定消息 id）
    notifyOrderEvent(db, {
      orderId,
      recipientId,
      type: NOTICE_TYPE.MESSAGE,
      title: '收到新消息',
      body: text.length > 100 ? text.slice(0, 100) + '…' : text,
      dedupeKey: `msg:${orderId}:${messageId}`,
    });

    return toMessageDto(db.prepare('SELECT * FROM order_messages WHERE id = ?').get(messageId));
  });
}

/** 列出订单内全部消息（按时间升序）；非参与方不可见。 */
export function listOrderMessages(db, { orderId, viewerId, limit = 200, offset = 0 } = {}) {
  requireOrderParticipant(db, orderId, viewerId);
  return db.prepare(
    'SELECT * FROM order_messages WHERE order_id = ? ORDER BY id ASC LIMIT ? OFFSET ?'
  ).all(orderId, Number(limit), Number(offset)).map(toMessageDto);
}

/** 获取订单会话上下文（订单信息 + 消息列表），供前端渲染会话页。 */
export function getOrderConversation(db, { orderId, viewerId }) {
  const order = requireOrderParticipant(db, orderId, viewerId);
  const messages = listOrderMessages(db, { orderId, viewerId });
  return {
    orderId: Number(order.id),
    orderNo: order.order_no,
    buyerId: Number(order.buyer_id),
    sellerId: Number(order.seller_id),
    status: order.status,
    messages,
  };
}

/** 将订单内「对方发来」的未读消息标记为已读（已读回执）。 */
export function markOrderMessagesRead(db, { orderId, readerId }) {
  requireOrderParticipant(db, orderId, readerId);
  const info = db.prepare(
    'UPDATE order_messages SET read_at = ? WHERE order_id = ? AND sender_id != ? AND read_at IS NULL'
  ).run(Date.now(), orderId, readerId);
  return Number(info.changes);
}

/** 统计订单内「对方发来」的未读消息数。 */
export function unreadMessageCount(db, { orderId, readerId }) {
  requireOrderParticipant(db, orderId, readerId);
  const row = db.prepare(
    'SELECT COUNT(*) AS c FROM order_messages WHERE order_id = ? AND sender_id != ? AND read_at IS NULL'
  ).get(orderId, readerId);
  return Number(row.c);
}

// ---------------------------------------------------------------------------
// 通知（交易提醒）
// ---------------------------------------------------------------------------

/**
 * 生成一条交易提醒（幂等：同 dedupeKey 不重复落库，服务重启后仍可去重）。
 */
export function notifyOrderEvent(db, { orderId, recipientId, type, title, body, dedupeKey }) {
  if (!recipientId) throw new DomainError(ErrorCode.INVALID_ARGUMENT, '缺少接收方');
  if (dedupeKey != null && String(dedupeKey).length > 0) {
    const existing = db.prepare('SELECT * FROM notifications WHERE dedupe_key = ?').get(String(dedupeKey));
    if (existing) return toNotificationDto(existing);
  }
  const info = db.prepare(
    'INSERT INTO notifications (order_id, recipient_id, type, title, body, dedupe_key, read_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    orderId ?? null,
    recipientId,
    type ?? NOTICE_TYPE.SYSTEM,
    title ?? '',
    body ?? null,
    dedupeKey != null ? String(dedupeKey) : null,
    null,
    Date.now()
  );
  return toNotificationDto(db.prepare('SELECT * FROM notifications WHERE id = ?').get(Number(info.lastInsertRowid)));
}

/** 列出某账号的通知（可按未读过滤）。 */
export function listNotifications(db, { accountId, unreadOnly = false, limit = 100, offset = 0 } = {}) {
  let sql = 'SELECT * FROM notifications WHERE recipient_id = ?';
  const params = [accountId];
  if (unreadOnly) sql += ' AND read_at IS NULL';
  sql += ' ORDER BY id DESC LIMIT ? OFFSET ?';
  return db.prepare(sql).all(...params, Number(limit), Number(offset)).map(toNotificationDto);
}

/** 将单条通知标记为已读；非接收方标记抛 FORBIDDEN（归属隔离）。 */
export function markNotificationRead(db, { notificationId, accountId }) {
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(notificationId);
  if (!row) throw new DomainError(ErrorCode.NOT_FOUND);
  if (Number(row.recipient_id) !== Number(accountId)) {
    throw new DomainError(ErrorCode.FORBIDDEN, '不可操作他人通知');
  }
  if (row.read_at == null) {
    db.prepare('UPDATE notifications SET read_at = ? WHERE id = ?').run(Date.now(), notificationId);
  }
  return toNotificationDto(db.prepare('SELECT * FROM notifications WHERE id = ?').get(notificationId));
}

/** 将某账号全部通知标记为已读。 */
export function markAllNotificationsRead(db, accountId) {
  const info = db.prepare('UPDATE notifications SET read_at = ? WHERE recipient_id = ? AND read_at IS NULL')
    .run(Date.now(), accountId);
  return Number(info.changes);
}

/** 某账号未读通知数。 */
export function unreadNotificationCount(db, accountId) {
  const row = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE recipient_id = ? AND read_at IS NULL')
    .get(accountId);
  return Number(row.c);
}

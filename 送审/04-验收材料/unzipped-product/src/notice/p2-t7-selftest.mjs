// src/notice/p2-t7-selftest.mjs
// 本地运行时自检（非交付验收测试，位于 fileScope 内）：
// 验证 FR-08 消息按订单隔离、非参与方不可见、消息/通知幂等去重与已读回执。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../shared/db.mjs';
import { ErrorCode } from '../shared/error-code.mjs';
import {
  migrateNotice,
  sendOrderMessage,
  listOrderMessages,
  markOrderMessagesRead,
  unreadMessageCount,
  notifyOrderEvent,
  listNotifications,
  markNotificationRead,
  unreadNotificationCount,
} from './p2-t7-impl.mjs';

/** 构造最小可用库：两个账号 + 一个订单。 */
function seed() {
  const db = openDb(':memory:');
  migrateNotice(db);
  const now = Date.now();
  db.prepare(
    'INSERT INTO accounts (student_id_hash, student_id_enc, name, role, credit_score, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('h-buyer', 'enc-buyer', '买家', 'student', 100, now);
  db.prepare(
    'INSERT INTO accounts (student_id_hash, student_id_enc, name, role, credit_score, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('h-seller', 'enc-seller', '卖家', 'student', 100, now);
  db.prepare(
    'INSERT INTO accounts (student_id_hash, student_id_enc, name, role, credit_score, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('h-other', 'enc-other', '路人', 'student', 100, now);
  db.prepare(
    'INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('ORD-T7-0001', 1, 2, 'pending_delivery', 9900, now, now);
  return db;
}

test('FR-08 消息按订单隔离：第三方不可发、不可读', () => {
  const db = seed();
  // 买家 -> 卖家
  const m = sendOrderMessage(db, { orderId: 1, senderId: 1, content: '请问什么时候可以自提？' });
  assert.equal(m.orderId, 1);
  assert.equal(m.senderId, 1);

  // 非参与方（account 3）发送 -> FORBIDDEN
  assert.throws(
    () => sendOrderMessage(db, { orderId: 1, senderId: 3, content: '偷看' }),
    (e) => e instanceof Error && e.code === ErrorCode.FORBIDDEN
  );
  // 非参与方读取 -> FORBIDDEN
  assert.throws(
    () => listOrderMessages(db, { orderId: 1, viewerId: 3 }),
    (e) => e instanceof Error && e.code === ErrorCode.FORBIDDEN
  );
  // 卖家可读且只能看到本订单消息
  const msgs = listOrderMessages(db, { orderId: 1, viewerId: 2 });
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].content, '请问什么时候可以自提？');
});

test('消息幂等推送：同一 clientToken 不重复落库', () => {
  const db = seed();
  const a = sendOrderMessage(db, { orderId: 1, senderId: 1, content: '你好', clientToken: 'tok-1' });
  const b = sendOrderMessage(db, { orderId: 1, senderId: 1, content: '你好', clientToken: 'tok-1' });
  assert.equal(a.id, b.id);
  const cnt = db.prepare('SELECT COUNT(*) AS c FROM order_messages WHERE order_id = 1').get();
  assert.equal(Number(cnt.c), 1);
});

test('已读回执与未读计数', () => {
  const db = seed();
  sendOrderMessage(db, { orderId: 1, senderId: 1, content: '第一条' });
  sendOrderMessage(db, { orderId: 1, senderId: 2, content: '第二条' });
  // 买家未读（卖家发的一条）
  assert.equal(unreadMessageCount(db, { orderId: 1, readerId: 1 }), 1);
  markOrderMessagesRead(db, { orderId: 1, readerId: 1 });
  assert.equal(unreadMessageCount(db, { orderId: 1, readerId: 1 }), 0);
});

test('通知幂等去重 + 隔离 + 未读计数', () => {
  const db = seed();
  const n1 = notifyOrderEvent(db, { orderId: 1, recipientId: 2, type: 'message', title: '新消息', body: '内容', dedupeKey: 'dedupe-1' });
  const n2 = notifyOrderEvent(db, { orderId: 1, recipientId: 2, type: 'message', title: '新消息', body: '内容', dedupeKey: 'dedupe-1' });
  assert.equal(n1.id, n2.id);
  const cnt = db.prepare('SELECT COUNT(*) AS c FROM notifications').get();
  assert.equal(Number(cnt.c), 1);

  // 通知归属隔离：account 1 不能标记 account 2 的通知
  assert.throws(
    () => markNotificationRead(db, { notificationId: n1.id, accountId: 1 }),
    (e) => e instanceof Error && e.code === ErrorCode.FORBIDDEN
  );
  assert.equal(unreadNotificationCount(db, 2), 1);
  markNotificationRead(db, { notificationId: n1.id, accountId: 2 });
  assert.equal(unreadNotificationCount(db, 2), 0);
  const listed = listNotifications(db, { accountId: 2, unreadOnly: true });
  assert.equal(listed.length, 0);
});

test('发消息自动生成对方交易提醒', () => {
  const db = seed();
  sendOrderMessage(db, { orderId: 1, senderId: 1, content: '在吗' });
  const n = listNotifications(db, { accountId: 2 });
  assert.equal(n.length, 1);
  assert.equal(n[0].type, 'message');
});

// src/payment/__selfcheck.mjs
// P2.T6 本地自检：真实 SQLite 文件 + 真实 payments/refunds 行，验证
// FR-06 回调签名与持久化幂等去重、FR-07 退款金额计算与补偿队列、
// NFR-03 事务一致性、NFR-07 重启恢复。任何断言失败即测试失败。
// 非 test/** 下的自动化验收用例，仅作为本切片交付前的证据。
// 运行：node --test src/payment/__selfcheck.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../shared/db.mjs';
import { ORDER_STATUS, PAYMENT_STATUS, REFUND_STATUS } from '../shared/constants.mjs';
import { ErrorCode } from '../shared/error-code.mjs';
import {
  migratePayment,
  computePaymentSignature,
  verifyPaymentSignature,
  payCallback,
  computeRefundableCents,
  refundOrder,
  listCompensationQueue,
  retryRefund,
  createSandboxGateway,
} from './p2-t6-impl.mjs';

function seedAccounts(db) {
  const now = Date.now();
  const ins = db.prepare(
    `INSERT INTO accounts (student_id_hash, student_id_enc, name, role, credit_score, created_at)
     VALUES (?, ?, ?, 'student', 100, ?)`
  );
  ins.run('buyer-hash', 'buyer-enc', '买方', now);
  ins.run('seller-hash', 'seller-enc', '卖方', now);
  const buyer = db.prepare('SELECT id FROM accounts WHERE student_id_hash = ?').get('buyer-hash');
  const seller = db.prepare('SELECT id FROM accounts WHERE student_id_hash = ?').get('seller-hash');
  db.prepare(
    `INSERT INTO products (seller_id, title, price_cents, status, created_at)
     VALUES (?, '自检商品', 9900, 'published', ?)`
  ).run(seller.id, now);
  return { buyerId: Number(buyer.id), sellerId: Number(seller.id) };
}

function createOrder(db, { buyerId, sellerId, orderNo, status, totalCents }) {
  const info = db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(orderNo, buyerId, sellerId, status, totalCents, Date.now(), Date.now());
  return Number(info.lastInsertRowid);
}

test('P2.T6 支付与退款回调模块自检', () => {
  const dir = mkdtempSync(join(tmpdir(), 'payment-selfcheck-'));
  const dbPath = join(dir, 'pay.db');
  const db = openDb(dbPath);
  migratePayment(db);
  const { buyerId, sellerId } = seedAccounts(db);

  // ------------------------------------------------------------------
  // FR-06 回调签名
  // ------------------------------------------------------------------
  const sig = computePaymentSignature({ orderNo: 'ORD-PAY-1', callbackToken: 'tok-1', amountCents: 9900 });
  assert.equal(typeof sig, 'string', '签名计算返回字符串');
  assert.equal(
    verifyPaymentSignature({ orderNo: 'ORD-PAY-1', callbackToken: 'tok-1', amountCents: 9900, signature: sig }),
    true,
    '合法签名校验通过'
  );
  assert.equal(
    verifyPaymentSignature({ orderNo: 'ORD-PAY-1', callbackToken: 'tok-1', amountCents: 9900, signature: sig + 'x' }),
    false,
    '篡改签名校验失败'
  );
  assert.equal(
    verifyPaymentSignature({ orderNo: 'ORD-PAY-1', callbackToken: 'tok-1', amountCents: 9800, signature: sig }),
    false,
    '金额不一致导致签名校验失败'
  );

  // ------------------------------------------------------------------
  // FR-06 支付回调：签名 + 幂等去重 + 入账
  // ------------------------------------------------------------------
  const orderId = createOrder(db, {
    buyerId, sellerId, orderNo: 'ORD-PAY-1', status: ORDER_STATUS.PENDING_PAYMENT, totalCents: 9900,
  });

  const first = payCallback(db, {
    orderNo: 'ORD-PAY-1', callbackToken: 'tok-1', amountCents: 9900, signature: sig,
  });
  assert.equal(first.duplicate, false, '首次回调非重复');
  assert.equal(first.status, PAYMENT_STATUS.SUCCEEDED, '首次回调入账成功');

  let order = db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId);
  assert.equal(order.status, ORDER_STATUS.PAID, '支付后订单状态 pending_payment -> paid');
  let payCount = db.prepare('SELECT COUNT(*) AS c FROM payments WHERE callback_token = ?').get('tok-1');
  assert.equal(Number(payCount.c), 1, '仅一条支付幂等记录');

  // 重复回调：不重复入账
  const dup = payCallback(db, {
    orderNo: 'ORD-PAY-1', callbackToken: 'tok-1', amountCents: 9900, signature: sig,
  });
  assert.equal(dup.duplicate, true, '重复回调识别为 duplicate');
  payCount = db.prepare('SELECT COUNT(*) AS c FROM payments WHERE callback_token = ?').get('tok-1');
  assert.equal(Number(payCount.c), 1, '重复回调不新增幂等记录（不重复入账）');
  order = db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId);
  assert.equal(order.status, ORDER_STATUS.PAID, '重复回调不重复发货/改状态');

  // 非法签名：拒绝
  assert.throws(
    () => payCallback(db, {
      orderNo: 'ORD-PAY-1', callbackToken: 'tok-bad', amountCents: 9900, signature: 'invalid-sig',
    }),
    (e) => e?.code === ErrorCode.PAYMENT_SIGNATURE_INVALID,
    '非法签名返回 PAYMENT_SIGNATURE_INVALID'
  );

  // 金额不匹配：拒绝
  assert.throws(
    () => payCallback(db, {
      orderNo: 'ORD-PAY-1', callbackToken: 'tok-amt',
      amountCents: 100, signature: computePaymentSignature({ orderNo: 'ORD-PAY-1', callbackToken: 'tok-amt', amountCents: 100 }),
    }),
    (e) => e?.code === ErrorCode.PAYMENT_AMOUNT_MISMATCH,
    '金额不匹配返回 PAYMENT_AMOUNT_MISMATCH'
  );

  // ------------------------------------------------------------------
  // FR-07 可退金额计算（按订单金额与已发货状态，整数分）
  // ------------------------------------------------------------------
  assert.equal(computeRefundableCents(ORDER_STATUS.PENDING_PAYMENT, 9900), 0, '待付款不可退');
  assert.equal(computeRefundableCents(ORDER_STATUS.COMPLETED, 9900), 0, '已完成不可退');
  assert.equal(computeRefundableCents(ORDER_STATUS.CANCELLED, 9900), 0, '已取消不可退');
  assert.equal(computeRefundableCents(ORDER_STATUS.PAID, 9900), 9900, '已付款全额可退');
  assert.equal(computeRefundableCents(ORDER_STATUS.PENDING_DELIVERY, 9900), 9900, '待交付（已发货）全额可退');
  assert.equal(computeRefundableCents(ORDER_STATUS.AFTER_SALE, 9900), 9900, '售后中全额可退');

  // ------------------------------------------------------------------
  // FR-07 退款成功 + 幂等
  // ------------------------------------------------------------------
  const refundOrderId = createOrder(db, {
    buyerId, sellerId, orderNo: 'ORD-REFUND-1', status: ORDER_STATUS.PAID, totalCents: 9900,
  });
  const okRefund = refundOrder(db, refundOrderId, buyerId, { refundGateway: createSandboxGateway() });
  assert.equal(okRefund.status, REFUND_STATUS.SUCCEEDED, '退款成功');
  assert.equal(okRefund.refundCents, 9900, '退款金额为整数分 9900');
  assert.equal(okRefund.compensated, false, '成功退款不进入补偿队列');

  order = db.prepare('SELECT status FROM orders WHERE id = ?').get(refundOrderId);
  assert.equal(order.status, ORDER_STATUS.AFTER_SALE, '退款后订单进入售后中');

  // 重复退款：幂等，不重复退款
  const dupRefund = refundOrder(db, refundOrderId, buyerId, { refundGateway: createSandboxGateway() });
  assert.equal(dupRefund.duplicate, true, '重复退款幂等返回 duplicate');
  const refundCount = db.prepare(
    "SELECT COUNT(*) AS c FROM refunds WHERE order_id = ? AND status = 'succeeded'"
  ).get(refundOrderId);
  assert.equal(Number(refundCount.c), 1, '不重复生成成功退款记录');

  // ------------------------------------------------------------------
  // FR-07 退款失败 -> 补偿队列 + 告警
  // ------------------------------------------------------------------
  const failRefundOrderId = createOrder(db, {
    buyerId, sellerId, orderNo: 'ORD-REFUND-FAIL', status: ORDER_STATUS.PAID, totalCents: 5500,
  });
  const failRefund = refundOrder(db, failRefundOrderId, buyerId, { refundGateway: createSandboxGateway({ fail: true }) });
  assert.equal(failRefund.status, REFUND_STATUS.FAILED, '退款失败进入补偿队列');
  assert.equal(failRefund.compensated, true, '标记为已补偿（入队）');

  let queue = listCompensationQueue(db);
  assert.equal(queue.length, 1, '补偿队列包含一条失败退款');
  assert.equal(queue[0].orderNo, 'ORD-REFUND-FAIL', '补偿队列记录关联正确订单');
  assert.equal(queue[0].amountCents, 5500, '补偿队列金额为整数分 5500');

  // 不可退（待付款）拒绝
  const noRefundOrderId = createOrder(db, {
    buyerId, sellerId, orderNo: 'ORD-NO-REFUND', status: ORDER_STATUS.PENDING_PAYMENT, totalCents: 9900,
  });
  assert.throws(
    () => refundOrder(db, noRefundOrderId, buyerId, { refundGateway: createSandboxGateway() }),
    (e) => e?.code === ErrorCode.REFUND_NOT_ALLOWED,
    '待付款订单退款返回 REFUND_NOT_ALLOWED'
  );

  // ------------------------------------------------------------------
  // NFR-07 重启恢复：幂等记录与补偿队列持久化
  // ------------------------------------------------------------------
  db.close();

  const db2 = openDb(dbPath);
  migratePayment(db2);

  // 重启后重复支付回调仍去重
  const dupAfterRestart = payCallback(db2, {
    orderNo: 'ORD-PAY-1', callbackToken: 'tok-1', amountCents: 9900, signature: sig,
  });
  assert.equal(dupAfterRestart.duplicate, true, '重启后重复回调仍去重');
  const payCountAfter = db2.prepare('SELECT COUNT(*) AS c FROM payments WHERE callback_token = ?').get('tok-1');
  assert.equal(Number(payCountAfter.c), 1, '重启后支付幂等记录未重复');

  // 重启后补偿队列仍可恢复
  const queueAfter = listCompensationQueue(db2);
  assert.equal(queueAfter.length, 1, '重启后补偿队列记录仍在');

  // 重试补偿队列：成功并递增重试次数
  const retried = retryRefund(db2, queueAfter[0].id, { refundGateway: createSandboxGateway() });
  assert.equal(retried.status, REFUND_STATUS.SUCCEEDED, '补偿队列重试成功');
  assert.equal(retried.retryCount, 2, '重试次数从 1 递增到 2');
  assert.equal(listCompensationQueue(db2).length, 0, '补偿队列重试后清空');

  db2.close();
  rmSync(dir, { recursive: true, force: true });
});

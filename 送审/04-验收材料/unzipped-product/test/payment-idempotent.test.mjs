// test/payment-idempotent.test.mjs — AC-06 FR-06 支付回调签名与持久化幂等去重
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { ORDER_STATUS } from '../src/shared/constants.mjs';
import { ErrorCode } from '../src/shared/error-code.mjs';

const dir = mkdtempSync(join(tmpdir(), 'payment-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

function setup() {
  const seller = data.loginByStudentId({ studentId: 'PAY-SELLER', name: '卖家' }).account;
  const buyer = data.loginByStudentId({ studentId: 'PAY-BUYER', name: '买家' }).account;
  const product = data.createProduct({
    sellerId: seller.id, title: '支付商品', description: '', condition: 'good',
    category: '数码', dept: '计算机', campus: '主校区', priceCents: 12345,
    status: 'published',
  });
  data.setInventory(product.id, 10);
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 1 }]);
  return { order, buyer };
}

test('FR-06 签名计算与校验（HMAC-SHA256）', () => {
  const args = { orderNo: 'ORD1', callbackToken: 'tok1', amountCents: 100 };
  const sig = data.computePaymentSignature(args);
  assert.equal(data.verifyPaymentSignature({ ...args, signature: sig }), true);
  assert.equal(data.verifyPaymentSignature({ ...args, signature: 'bad' }), false);
});

test('FR-06 支付回调成功将订单置为已付款', () => {
  const { order } = setup();
  const cbToken = 'cb-' + Math.random().toString(36).slice(2);
  const sig = data.computePaymentSignature({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents });
  const r = data.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents, signature: sig });
  assert.equal(r.duplicate, false);
  assert.equal(data.getOrder(order.id).status, ORDER_STATUS.PAID);
});

test('FR-06 重复回调幂等去重，不重复入账', () => {
  const { order } = setup();
  const cbToken = 'cb-' + Math.random().toString(36).slice(2);
  const sig = data.computePaymentSignature({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents });
  data.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents, signature: sig });
  const dup = data.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents, signature: sig });
  assert.equal(dup.duplicate, true);
  // 幂等记录持久化，支付记录仅一条
  const rows = db.prepare('SELECT COUNT(*) AS c FROM payments WHERE callback_token = ?').get(cbToken);
  assert.equal(Number(rows.c), 1);
});

test('FR-06 签名错误拒绝入账', () => {
  const { order } = setup();
  assert.throws(
    () => data.payCallback({ orderNo: order.orderNo, callbackToken: 'bad-sig', amountCents: order.totalCents, signature: 'wrong' }),
    (e) => e.code === ErrorCode.PAYMENT_SIGNATURE_INVALID,
  );
  assert.equal(data.getOrder(order.id).status, ORDER_STATUS.PENDING_PAYMENT);
});

test('FR-06 金额不一致拒绝入账', () => {
  const { order } = setup();
  const cbToken = 'cb-amt';
  const sig = data.computePaymentSignature({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: 1 });
  assert.throws(
    () => data.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: 1, signature: sig }),
    (e) => e.code === ErrorCode.PAYMENT_AMOUNT_MISMATCH,
  );
});

test('FR-06 幂等记录跨重启持久化', () => {
  const { order } = setup();
  const cbToken = 'cb-restart';
  const sig = data.computePaymentSignature({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents });
  data.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents, signature: sig });

  const db2 = openDb(dbPath);
  try {
    const data2 = createDataLayer(db2);
    const dup = data2.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents, signature: sig });
    assert.equal(dup.duplicate, true);
  } finally {
    db2.close();
  }
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

// test/order-state.test.mjs — AC-05 FR-05 六态订单状态机与非法迁移
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { ORDER_STATUS, ORDER_TRANSITIONS } from '../src/shared/constants.mjs';
import { canTransition, nextStates } from '../src/order/p2-t5-impl.mjs';
import { ErrorCode } from '../src/shared/error-code.mjs';

const dir = mkdtempSync(join(tmpdir(), 'orderstate-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

const { seller, buyer, product } = (() => {
  const seller = data.loginByStudentId({ studentId: 'OS-SELLER', name: '卖家' }).account;
  const buyer = data.loginByStudentId({ studentId: 'OS-BUYER', name: '买家' }).account;
  const product = data.createProduct({
    sellerId: seller.id, title: '订单状态商品', description: '', condition: 'good',
    category: '数码', dept: '计算机', campus: '主校区', priceCents: 10000,
    status: 'published',
  });
  data.setInventory(product.id, 10);
  return { seller, buyer, product };
})();

test('FR-05 六态定义完整', () => {
  const states = Object.values(ORDER_STATUS);
  assert.equal(states.length, 6);
  for (const s of states) assert.equal(typeof s, 'string');
});

test('FR-05 状态迁移表含合法有向边', () => {
  assert.deepEqual(nextStates(ORDER_STATUS.PENDING_PAYMENT), [ORDER_STATUS.PAID, ORDER_STATUS.CANCELLED]);
  assert.ok(canTransition(ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.PAID));
  assert.ok(canTransition(ORDER_STATUS.PAID, ORDER_STATUS.PENDING_DELIVERY));
  assert.ok(canTransition(ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.COMPLETED));
});

test('FR-05 主链路迁移：待付款 -> 已付款 -> 待交付 -> 已完成', () => {
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 1 }]);
  assert.equal(order.status, ORDER_STATUS.PENDING_PAYMENT);

  const paid = data.transitionOrder(order.id, ORDER_STATUS.PAID, buyer.id, '支付');
  assert.equal(paid.status, ORDER_STATUS.PAID);
  assert.ok(paid.paidAt);

  const pd = data.transitionOrder(order.id, ORDER_STATUS.PENDING_DELIVERY, seller.id, '发货');
  assert.equal(pd.status, ORDER_STATUS.PENDING_DELIVERY);

  const done = data.transitionOrder(order.id, ORDER_STATUS.COMPLETED, buyer.id, '确认');
  assert.equal(done.status, ORDER_STATUS.COMPLETED);
  assert.ok(done.completedAt);
});

test('FR-05 非法状态迁移返回错误码', () => {
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 1 }]);
  // 待付款 -> 已完成 非法
  assert.throws(
    () => data.transitionOrder(order.id, ORDER_STATUS.COMPLETED, buyer.id),
    (e) => e.code === ErrorCode.INVALID_ORDER_STATE_TRANSITION,
  );
  // 待付款 -> 待交付 非法
  assert.throws(
    () => data.transitionOrder(order.id, ORDER_STATUS.PENDING_DELIVERY, buyer.id),
    (e) => e.code === ErrorCode.INVALID_ORDER_STATE_TRANSITION,
  );
});

test('FR-05 已完成与已取消为终态，无出边', () => {
  assert.deepEqual(ORDER_TRANSITIONS[ORDER_STATUS.COMPLETED], []);
  assert.deepEqual(ORDER_TRANSITIONS[ORDER_STATUS.CANCELLED], []);
});

test('FR-05 取消订单恢复预占库存', () => {
  const before = data.getProduct(product.id);
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 2 }]);
  const reservedAfter = data.getProduct(product.id).reserved;
  assert.equal(reservedAfter, before.reserved + 2);
  data.cancelOrder(order.id, buyer.id, '取消');
  const after = data.getProduct(product.id);
  assert.equal(after.reserved, before.reserved);
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

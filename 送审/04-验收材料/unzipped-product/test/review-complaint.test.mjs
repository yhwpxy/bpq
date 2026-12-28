// test/review-complaint.test.mjs — AC-07 FR-09 双向评价与投诉工单升级（FR-10）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { ORDER_STATUS, COMPLAINT_STATUS } from '../src/shared/constants.mjs';
import { ErrorCode } from '../src/shared/error-code.mjs';

const dir = mkdtempSync(join(tmpdir(), 'review-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

function setupCompletedOrder() {
  const seller = data.loginByStudentId({ studentId: 'RV-SELLER', name: '卖家' }).account;
  const buyer = data.loginByStudentId({ studentId: 'RV-BUYER', name: '买家' }).account;
  const product = data.createProduct({
    sellerId: seller.id, title: '评价商品', description: '', condition: 'good',
    category: '数码', dept: '计算机', campus: '主校区', priceCents: 5000,
    status: 'published',
  });
  data.setInventory(product.id, 10);
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 1 }]);
  data.transitionOrder(order.id, ORDER_STATUS.PAID, buyer.id);
  data.transitionOrder(order.id, ORDER_STATUS.PENDING_DELIVERY, seller.id);
  data.transitionOrder(order.id, ORDER_STATUS.COMPLETED, buyer.id);
  return { seller, buyer, order };
}

test('FR-09 交易完成后双方互评', () => {
  const { seller, buyer, order } = setupCompletedOrder();
  const r1 = data.createReview(order.id, buyer.id, { rating: 5, comment: '很好' });
  assert.equal(r1.revieweeId, seller.id);
  const r2 = data.createReview(order.id, seller.id, { rating: 4, comment: '买家爽快' });
  assert.equal(r2.revieweeId, buyer.id);
});

test('FR-09 评价影响信用分', () => {
  const { seller, buyer, order } = setupCompletedOrder();
  const before = data.getAccountById(seller.id).credit_score;
  data.createReview(order.id, buyer.id, { rating: 5, comment: '好评' });
  const after = data.getAccountById(seller.id).credit_score;
  assert.ok(after > before);
});

test('FR-09 同一订单每人只能评价一次', () => {
  const { buyer, order } = setupCompletedOrder();
  data.createReview(order.id, buyer.id, { rating: 5, comment: '一次' });
  assert.throws(
    () => data.createReview(order.id, buyer.id, { rating: 1, comment: '二次' }),
    (e) => e.code === ErrorCode.DUPLICATE_REVIEW,
  );
});

test('FR-09 未完成订单不可评价', () => {
  const seller = data.loginByStudentId({ studentId: 'RV-S2', name: '卖家' }).account;
  const buyer = data.loginByStudentId({ studentId: 'RV-B2', name: '买家' }).account;
  const product = data.createProduct({
    sellerId: seller.id, title: '未完成', description: '', condition: 'good',
    category: '数码', dept: '计算机', campus: '主校区', priceCents: 1000, status: 'published',
  });
  data.setInventory(product.id, 5);
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 1 }]);
  assert.throws(
    () => data.createReview(order.id, buyer.id, { rating: 5 }),
    (e) => e.code === ErrorCode.REVIEW_NOT_ALLOWED,
  );
});

test('FR-10 投诉工单创建与超时自动升级', () => {
  const { buyer, order } = setupCompletedOrder();
  const complaint = data.createComplaint(buyer.id, { targetType: 'product', targetId: 1, orderId: order.id, reason: '描述不符' });
  assert.equal(complaint.status, COMPLAINT_STATUS.OPEN);

  // 将 SLA 截止时间拨回过去，模拟超时
  db.prepare('UPDATE complaints SET sla_deadline = ? WHERE id = ?').run(Date.now() - 1000, complaint.id);
  const escalated = data.escalateExpiredComplaints();
  assert.equal(escalated.length, 1);
  assert.equal(escalated[0].id, complaint.id);
  const row = db.prepare('SELECT status FROM complaints WHERE id = ?').get(complaint.id);
  assert.equal(row.status, COMPLAINT_STATUS.ESCALATED);
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

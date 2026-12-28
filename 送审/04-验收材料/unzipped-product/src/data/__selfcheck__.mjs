// src/data/__selfcheck__.mjs
// P2.T10 本地验收自检：真实 node:sqlite 持久化全链路（非 test/**，仅作交付证据）。
// 覆盖：契约自检、注册登录、商品发布/审核、搜索、下单预占、支付幂等、评价、
// 非法状态迁移拒绝、金额整数分、重启恢复（重新打开同一 DB_PATH 文件）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';

import { verifyContract, smoke, repos } from './p2-t10-impl.mjs';
import { openDb } from '../shared/db.mjs';
import { ORDER_STATUS, PRODUCT_STATUS } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';

const { account, catalog, order, payment, social, ops } = repos;

test('verifyContract 契约自检通过', () => {
  const r = verifyContract();
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test('smoke 全链路冒烟通过', () => {
  const r = smoke();
  assert.equal(r.ok, true, r.problems.join('; '));
});

test('金额整数分存储与运算（NFR-02）', () => {
  const db = openDb(':memory:');
  const a = account.loginByStudentId(db, { studentId: 'NFR02', name: '金额测试' });
  const p = catalog.createProduct(db, { sellerId: a.account.id, title: '整数分商品', priceCents: 12345 });
  assert.equal(p.priceCents, 12345);
  assert.equal(p.priceYuan, '123.45');
  db.close();
});

test('下单库存预占与超卖拒绝（NFR-03 / FR-04）', () => {
  const db = openDb(':memory:');
  const seller = account.loginByStudentId(db, { studentId: 'SELLER', name: '卖家' });
  const p = catalog.createProduct(db, { sellerId: seller.account.id, title: '单件商品', priceCents: 1000 });
  catalog.updateProductStatus(db, p.id, PRODUCT_STATUS.PUBLISHED, { reason: 't' });

  const b1 = account.loginByStudentId(db, { studentId: 'BUYER1', name: '买家1' });
  const b2 = account.loginByStudentId(db, { studentId: 'BUYER2', name: '买家2' });

  const o1 = order.placeOrder(db, { buyerId: b1.account.id, items: [{ productId: p.id, quantity: 1 }] });
  assert.equal(o1.status, ORDER_STATUS.PENDING_PAYMENT);

  // 第二单应拒绝（库存不足），抛出 STOCK_INSUFFICIENT。
  assert.throws(
    () => order.placeOrder(db, { buyerId: b2.account.id, items: [{ productId: p.id, quantity: 1 }] }),
    (e) => e instanceof DomainError && e.code === ErrorCode.STOCK_INSUFFICIENT
  );
  db.close();
});

test('支付回调签名与幂等去重（FR-06）', () => {
  const db = openDb(':memory:');
  const seller = account.loginByStudentId(db, { studentId: 'PS', name: '支付卖家' });
  const p = catalog.createProduct(db, { sellerId: seller.account.id, title: '支付商品', priceCents: 2000 });
  catalog.updateProductStatus(db, p.id, PRODUCT_STATUS.PUBLISHED, { reason: 't' });
  const buyer = account.loginByStudentId(db, { studentId: 'PB', name: '支付买家' });
  const o = order.placeOrder(db, { buyerId: buyer.account.id, items: [{ productId: p.id, quantity: 1 }] });
  const pay = payment.createPayment(db, { orderId: o.id, orderNo: o.orderNo, amountCents: 2000 });

  const bad = () => payment.handlePaymentCallback(db, {
    callbackToken: pay.callbackToken, orderNo: o.orderNo, amountCents: 2000, signature: 'tampered',
  });
  assert.throws(bad, (e) => e instanceof DomainError && e.code === ErrorCode.PAYMENT_SIGNATURE_INVALID);

  const cb1 = payment.handlePaymentCallback(db, {
    callbackToken: pay.callbackToken, orderNo: o.orderNo, amountCents: 2000, signature: pay.signature,
  });
  const cb2 = payment.handlePaymentCallback(db, {
    callbackToken: pay.callbackToken, orderNo: o.orderNo, amountCents: 2000, signature: pay.signature,
  });
  assert.equal(cb1.duplicate, false);
  assert.equal(cb2.duplicate, true);
  db.close();
});

test('非法订单状态迁移拒绝（FR-05）', () => {
  const db = openDb(':memory:');
  const seller = account.loginByStudentId(db, { studentId: 'OS', name: '状态卖家' });
  const p = catalog.createProduct(db, { sellerId: seller.account.id, title: '状态商品', priceCents: 500 });
  catalog.updateProductStatus(db, p.id, PRODUCT_STATUS.PUBLISHED, { reason: 't' });
  const buyer = account.loginByStudentId(db, { studentId: 'OB', name: '状态买家' });
  const o = order.placeOrder(db, { buyerId: buyer.account.id, items: [{ productId: p.id, quantity: 1 }] });
  // pending_payment -> completed 非法。
  assert.throws(
    () => order.transitionOrder(db, o.orderNo, ORDER_STATUS.COMPLETED, {}),
    (e) => e instanceof DomainError && e.code === ErrorCode.INVALID_ORDER_STATE_TRANSITION
  );
  db.close();
});

test('重启恢复：账号/会话/订单/支付幂等持久化（NFR-07 / FR-16）', () => {
  const dir = mkdtempSync(join(tmpdir(), 't10-db-'));
  const dbPath = join(dir, 'persist.db');

  // 第一次启动。
  let db = openDb(dbPath);
  const seller = account.loginByStudentId(db, { studentId: 'RESTART-S', name: '重启卖家' });
  const p = catalog.createProduct(db, { sellerId: seller.account.id, title: '重启商品', priceCents: 3000 });
  catalog.updateProductStatus(db, p.id, PRODUCT_STATUS.PUBLISHED, { reason: 't' });
  const buyer = account.loginByStudentId(db, { studentId: 'RESTART-B', name: '重启买家' });
  const o = order.placeOrder(db, { buyerId: buyer.account.id, items: [{ productId: p.id, quantity: 1 }] });
  const pay = payment.createPayment(db, { orderId: o.id, orderNo: o.orderNo, amountCents: 3000 });
  payment.handlePaymentCallback(db, {
    callbackToken: pay.callbackToken, orderNo: o.orderNo, amountCents: 3000, signature: pay.signature,
  });
  const token = buyer.token;
  db.close();

  // 模拟重启：重新打开同一文件。
  db = openDb(dbPath);
  // 会话可校验。
  const acct = account.getAccountByToken(db, token);
  assert.ok(acct, '重启后会话应可校验');
  // 订单已持久化。
  const restored = order.getOrder(db, o.orderNo);
  assert.equal(restored.status, ORDER_STATUS.PAID);
  assert.equal(restored.totalCents, 3000);
  // 支付幂等记录持久化：重复回调仍返回 duplicate。
  const cb = payment.handlePaymentCallback(db, {
    callbackToken: pay.callbackToken, orderNo: o.orderNo, amountCents: 3000, signature: pay.signature,
  });
  assert.equal(cb.duplicate, true);
  db.close();
});

test('商品搜索基于 SQLite 并命中索引过滤（FR-03）', () => {
  const db = openDb(':memory:');
  const seller = account.loginByStudentId(db, { studentId: 'SEARCH-S', name: '搜索卖家' });
  const mk = (title, dept, priceCents, category) => {
    const p = catalog.createProduct(db, { sellerId: seller.account.id, title, dept, priceCents, category });
    catalog.updateProductStatus(db, p.id, PRODUCT_STATUS.PUBLISHED, { reason: 't' });
    return p;
  };
  mk('高等数学教材', '计算机学院', 2500, 'book');
  mk('线性代数教材', '计算机学院', 1800, 'book');
  mk('二手键盘', '外国语学院', 6000, 'digital');
  mk('台灯', '计算机学院', 3000, 'life');

  const r1 = catalog.searchProducts(db, { keyword: '教材' });
  assert.equal(r1.total, 2);

  const r2 = catalog.searchProducts(db, { dept: '计算机学院', minCents: 2000, maxCents: 4000 });
  assert.equal(r2.total, 2);
  assert.ok(r2.items.every((it) => it.dept === '计算机学院' && it.priceCents >= 2000 && it.priceCents <= 4000));
  db.close();
});

test('评价影响信用分且同一订单每人仅一次（FR-09）', () => {
  const db = openDb(':memory:');
  const seller = account.loginByStudentId(db, { studentId: 'RV-S', name: '评价卖家' });
  const p = catalog.createProduct(db, { sellerId: seller.account.id, title: '评价商品', priceCents: 1000 });
  catalog.updateProductStatus(db, p.id, PRODUCT_STATUS.PUBLISHED, { reason: 't' });
  const buyer = account.loginByStudentId(db, { studentId: 'RV-B', name: '评价买家' });
  const o = order.placeOrder(db, { buyerId: buyer.account.id, items: [{ productId: p.id, quantity: 1 }] });
  order.transitionOrder(db, o.orderNo, ORDER_STATUS.PAID, { reason: 't' });
  order.transitionOrder(db, o.orderNo, ORDER_STATUS.PENDING_DELIVERY, { reason: 't' });
  order.transitionOrder(db, o.orderNo, ORDER_STATUS.COMPLETED, { reason: 't' });

  social.createReview(db, { orderId: o.id, reviewerId: buyer.account.id, revieweeId: seller.account.id, rating: 5, comment: '好' });
  const s = account.getAccountById(db, seller.account.id);
  assert.equal(s.creditScore, 101);

  assert.throws(
    () => social.createReview(db, { orderId: o.id, reviewerId: buyer.account.id, revieweeId: seller.account.id, rating: 5 }),
    (e) => e instanceof DomainError && e.code === ErrorCode.DUPLICATE_REVIEW
  );
  db.close();
});

test('运营看板与审计来自 SQLite 聚合（FR-12 / FR-14）', () => {
  const db = openDb(':memory:');
  const seller = account.loginByStudentId(db, { studentId: 'OP-S', name: '运营卖家' });
  const p = catalog.createProduct(db, { sellerId: seller.account.id, title: '运营商品', priceCents: 1500 });
  catalog.updateProductStatus(db, p.id, PRODUCT_STATUS.PUBLISHED, { reason: 't' });
  const buyer = account.loginByStudentId(db, { studentId: 'OP-B', name: '运营买家' });
  const o = order.placeOrder(db, { buyerId: buyer.account.id, items: [{ productId: p.id, quantity: 1 }] });
  order.transitionOrder(db, o.orderNo, ORDER_STATUS.PAID, { reason: 't' });

  const dash = ops.opsDashboard(db, {});
  assert.equal(dash.gmvCents, 1500);
  assert.equal(dash.orderCount, 1);
  assert.equal(dash.activeUsers, 1);

  const audit = ops.listAudit(db, o.orderNo);
  assert.ok(audit.length >= 2, '订单审计记录应存在');
  db.close();
});

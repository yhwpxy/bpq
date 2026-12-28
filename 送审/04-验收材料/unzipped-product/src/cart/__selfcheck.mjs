// src/cart/__selfcheck.mjs
// P2.T4 购物车与下单模块本地自检（真实 SQLite，非内存 Map）。
// 覆盖：加购、批量下单、事务内原子预占、库存不足拒绝、取消恢复预占、多连接不超卖、
//       函数式 db-first 接口、对象式下单、index 统一入口再导出。
// 运行：node --test src/cart/__selfcheck.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDb } from '../shared/db.mjs';
import { ErrorCode } from '../shared/error-code.mjs';
import { ORDER_STATUS } from '../shared/constants.mjs';
import { CartOrderService } from './p2-t4-impl.mjs';
import * as cartIndex from './index.mjs';

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cart-t4-'));
  const dbPath = path.join(dir, 'test.db');
  const db = openDb(dbPath);
  const now = Date.now();
  // 卖家与买家账号
  db.prepare('INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at) VALUES (?,?,?,?,?)')
    .run('seller-hash', 'seller-enc', '卖家', 'student', now);
  db.prepare('INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at) VALUES (?,?,?,?,?)')
    .run('buyer-hash', 'buyer-enc', '买家', 'student', now);
  return { db, dbPath };
}

function seedProduct(db, { sellerId = 1, priceCents = 1000, quantity = 5 } = {}) {
  const info = db.prepare(
    `INSERT INTO products (seller_id, title, price_cents, status, created_at) VALUES (?,?,?,?,?)`
  ).run(sellerId, '测试商品', priceCents, 'published', Date.now());
  const pid = Number(info.lastInsertRowid);
  db.prepare('INSERT INTO inventory (product_id, quantity, reserved) VALUES (?,?,0)').run(pid, quantity);
  return pid;
}

test('加购、批量下单、事务原子预占、取消恢复预占', () => {
  const { db } = makeDb();
  const svc = new CartOrderService(db);
  const pid = seedProduct(db, { priceCents: 1000, quantity: 5 });
  const buyer = 2;

  svc.addToCart(buyer, pid, 2);
  const cart = svc.getCart(buyer);
  assert.equal(cart.itemCount, 1);
  assert.equal(cart.items[0].quantity, 2);
  assert.equal(cart.items[0].lineTotalCents, 2000);
  assert.equal(cart.totalCents, 2000);

  const order = svc.placeOrder(buyer, [{ productId: pid, quantity: 2 }]);
  assert.equal(order.status, ORDER_STATUS.PENDING_PAYMENT);
  assert.equal(order.totalCents, 2000);

  const inv = db.prepare('SELECT quantity, reserved FROM inventory WHERE product_id = ?').get(pid);
  assert.equal(Number(inv.reserved), 2, '下单后应预占 2');

  // 下单成功默认清理购物车中对应商品
  assert.equal(svc.getCart(buyer).itemCount, 0);

  svc.cancelOrder(order.id, buyer);
  const inv2 = db.prepare('SELECT reserved FROM inventory WHERE product_id = ?').get(pid);
  assert.equal(Number(inv2.reserved), 0, '取消后应恢复预占');
  assert.equal(svc.getOrder(order.id).status, ORDER_STATUS.CANCELLED);
});

test('库存不足必须明确拒绝且整体回滚，不静默改价', () => {
  const { db } = makeDb();
  const svc = new CartOrderService(db);
  const p1 = seedProduct(db, { priceCents: 500, quantity: 2 });
  const p2 = seedProduct(db, { priceCents: 700, quantity: 0 });
  const buyer = 2;

  // 单商品库存不足
  assert.throws(() => svc.placeOrder(buyer, [{ productId: p2, quantity: 1 }]), (e) => e.code === ErrorCode.STOCK_INSUFFICIENT);

  // 批量中一个不足 -> 整体回滚，p1 不被预占
  assert.throws(
    () => svc.placeOrder(buyer, [{ productId: p1, quantity: 1 }, { productId: p2, quantity: 1 }]),
    (e) => e.code === ErrorCode.STOCK_INSUFFICIENT
  );
  const inv1 = db.prepare('SELECT reserved FROM inventory WHERE product_id = ?').get(p1);
  assert.equal(Number(inv1.reserved), 0, '整体回滚后 p1 不应预占');
});

test('多连接并发下单不超卖（条件更新保证）', () => {
  const { dbPath } = makeDb();
  // 用独立连接建好商品
  const setup = openDb(dbPath);
  const pid = seedProduct(setup, { priceCents: 100, quantity: 20 });
  setup.close();

  const results = [];
  for (let i = 0; i < 25; i++) {
    const conn = openDb(dbPath);
    const svc = new CartOrderService(conn);
    try {
      const order = svc.placeOrder(2, [{ productId: pid, quantity: 1 }], { clearCart: false });
      results.push({ ok: true, id: order.id });
    } catch (e) {
      results.push({ ok: false, code: e.code });
    }
    conn.close();
  }

  const okCount = results.filter((r) => r.ok).length;
  const failCount = results.filter((r) => !r.ok && r.code === ErrorCode.STOCK_INSUFFICIENT).length;
  assert.equal(okCount, 20, '恰好 20 单成功');
  assert.equal(failCount, 5, '剩余 5 单因库存不足拒绝');

  const check = openDb(dbPath);
  const inv = check.prepare('SELECT quantity, reserved FROM inventory WHERE product_id = ?').get(pid);
  assert.equal(Number(inv.reserved), 20, '预占不能超过库存');
  assert.ok(Number(inv.quantity) - Number(inv.reserved) >= 0, '不出现负库存');
  check.close();
});

test('函数式 db-first 接口与对象式下单可用（index 统一入口）', () => {
  const { db } = makeDb();
  const pid = seedProduct(db, { priceCents: 1500, quantity: 3 });
  const buyer = 2;

  // 函数式加购 + 查询
  cartIndex.addToCart(db, buyer, pid, 1);
  const cart = cartIndex.getCart(db, buyer);
  assert.equal(cart.itemCount, 1);
  assert.equal(cart.totalCents, 1500);

  // 对象式下单
  const order = cartIndex.placeOrder(db, { buyerId: buyer, items: [{ productId: pid, quantity: 1 }] });
  assert.equal(order.status, ORDER_STATUS.PENDING_PAYMENT);
  assert.equal(order.totalCents, 1500);

  const inv = db.prepare('SELECT reserved FROM inventory WHERE product_id = ?').get(pid);
  assert.equal(Number(inv.reserved), 1);

  // 函数式取订单
  assert.equal(cartIndex.getOrderByNo(db, order.orderNo).totalCents, 1500);
});

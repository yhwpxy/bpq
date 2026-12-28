// test/persistence.test.mjs — AC-13 NFR-07 / FR-01 / FR-06 / FR-16 SQLite 迁移与重启持久化
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { SCHEMA_VERSION } from '../src/shared/schema.mjs';

const dir = mkdtempSync(join(tmpdir(), 'persist-'));
const dbPath = join(dir, 'test.sqlite');

test('NFR-07 启动执行幂等迁移，schema 版本正确', () => {
  const db = openDb(dbPath);
  const v = db.prepare('SELECT version FROM schema_version LIMIT 1').get();
  assert.equal(Number(v.version), SCHEMA_VERSION);
  db.close();
});

test('NFR-07 迁移幂等：重复迁移不报错、版本不变', () => {
  const db = openDb(dbPath);
  assert.doesNotThrow(() => migrate(db));
  migrate(db);
  const v = db.prepare('SELECT version FROM schema_version LIMIT 1').get();
  assert.equal(Number(v.version), SCHEMA_VERSION);
  db.close();
});

test('NFR-07 至少存在账号/会话、商品/库存、订单/支付三类用户表', () => {
  const db = openDb(dbPath);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  for (const t of ['accounts', 'sessions', 'products', 'inventory', 'orders', 'payments']) {
    assert.ok(tables.includes(t), `缺少表 ${t}`);
  }
  db.close();
});

test('NFR-07 / FR-01 / FR-06 重启后账号/会话/商品/订单/支付幂等保留', () => {
  const db = openDb(dbPath);
  const data = createDataLayer(db);

  const seller = data.loginByStudentId({ studentId: 'PERSIST-SELLER', name: '卖家' }).account;
  const buyer = data.loginByStudentId({ studentId: 'PERSIST-BUYER', name: '买家' }).account;
  const login = data.loginByStudentId({ studentId: 'PERSIST-BUYER', name: '买家' });
  const product = data.createProduct({
    sellerId: seller.id, title: '持久化商品', description: '', condition: 'good',
    category: '数码', dept: '计算机', campus: '主校区', priceCents: 3000, status: 'published',
  });
  data.setInventory(product.id, 5);
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 1 }]);
  const cbToken = 'persist-cb';
  const sig = data.computePaymentSignature({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents });
  data.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents, signature: sig });
  data.addToCart(buyer.id, product.id, 1);
  db.close();

  // 模拟重启：全新连接同一文件
  const db2 = openDb(dbPath);
  const data2 = createDataLayer(db2);

  // 账号与会话恢复
  assert.ok(data2.getAccountByToken(login.token));
  // 商品与库存恢复
  const prod = data2.getProduct(product.id);
  assert.equal(prod.title, '持久化商品');
  assert.equal(prod.reserved, 1);
  // 订单恢复
  const ord = data2.getOrder(order.id);
  assert.equal(ord.status, 'paid');
  assert.equal(ord.totalCents, 3000);
  // 支付幂等恢复：重复回调仍去重
  const dup = data2.payCallback({ orderNo: order.orderNo, callbackToken: cbToken, amountCents: order.totalCents, signature: sig });
  assert.equal(dup.duplicate, true);
  // 购物车恢复
  assert.equal(data2.getCart(buyer.id).length, 1);
  db2.close();
});

test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

// test/cart-order.test.mjs — AC-04 FR-04 SQLite 事务原子预占库存与超卖拒绝
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { PRODUCT_STATUS } from '../src/shared/constants.mjs';
import { ErrorCode } from '../src/shared/error-code.mjs';

const dir = mkdtempSync(join(tmpdir(), 'cartorder-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

function setup() {
  const seller = data.loginByStudentId({ studentId: 'SELLER', name: '卖家' }).account;
  const buyer = data.loginByStudentId({ studentId: 'BUYER', name: '买家' }).account;
  const p = data.createProduct({
    sellerId: seller.id, title: '限量球鞋', description: '', condition: 'good',
    category: '服饰', dept: '体育学院', campus: '主校区', priceCents: 99900,
    status: PRODUCT_STATUS.PUBLISHED,
  });
  data.setInventory(p.id, 3);
  return { seller, buyer, product: p };
}

test('FR-04 加入购物车并查询', () => {
  const { buyer, product } = setup();
  data.addToCart(buyer.id, product.id, 2);
  const cart = data.getCart(buyer.id);
  assert.equal(cart.length, 1);
  assert.equal(cart[0].quantity, 2);
  assert.equal(cart[0].priceCents, 99900);
});

test('FR-04 下单在事务内原子预占库存', () => {
  const { buyer, product } = setup();
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 2 }]);
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.totalCents, 199800);
  const after = data.getProduct(product.id);
  assert.equal(after.reserved, 2);
  assert.equal(after.available, 1);
});

test('FR-04 库存不足必须明确拒绝而非静默改价', () => {
  const { buyer, product } = setup();
  assert.throws(
    () => data.placeOrder(buyer.id, [{ productId: product.id, quantity: 5 }]),
    (e) => e.code === ErrorCode.STOCK_INSUFFICIENT,
  );
  // 失败后库存未变
  const after = data.getProduct(product.id);
  assert.equal(after.reserved, 0);
  assert.equal(after.available, 3);
});

test('FR-04 批量下单金额为整数分合计', () => {
  const { seller, buyer } = setup();
  const p2 = data.createProduct({
    sellerId: seller.id, title: '第二件', description: '', condition: 'good',
    category: '图书', dept: '文学院', campus: '主校区', priceCents: 500,
    status: PRODUCT_STATUS.PUBLISHED,
  });
  data.setInventory(p2.id, 5);
  const order = data.placeOrder(buyer.id, [
    { productId: setup().product.id, quantity: 1 },
    { productId: p2.id, quantity: 2 },
  ]);
  assert.equal(order.totalCents, 99900 + 1000);
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

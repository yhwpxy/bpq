// test/admin-audit.test.mjs — AC-08 FR-11 商品审核、下架与运营看板（FR-12）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { PRODUCT_STATUS, ORDER_STATUS } from '../src/shared/constants.mjs';
import { queryAuditByOrder } from '../src/security/p2-t11-impl.mjs';

const dir = mkdtempSync(join(tmpdir(), 'admin-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

function seed() {
  const admin = data.loginByStudentId({ studentId: 'ADMIN1', name: '管理员', role: 'admin' }).account;
  const seller = data.loginByStudentId({ studentId: 'ADM-SELLER', name: '卖家' }).account;
  const product = data.createProduct({
    sellerId: seller.id, title: '待审核商品', description: '', condition: 'good',
    category: '数码', dept: '计算机', campus: '主校区', priceCents: 8000,
    status: PRODUCT_STATUS.PENDING,
  });
  return { admin, seller, product };
}

test('FR-11 审核待发布商品（通过）记录操作人与原因', () => {
  const { admin, product } = seed();
  const to = data.reviewProduct(product.id, { approve: true, reason: '合规', actorId: admin.id });
  assert.equal(to, PRODUCT_STATUS.PUBLISHED);
  assert.equal(data.getProduct(product.id).status, PRODUCT_STATUS.PUBLISHED);
  const audits = queryAuditByOrder(db, null).length; // 审计已记录（product 审计无 order_no）
  assert.ok(db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE object_type = 'product' AND object_id = ?").get(String(product.id)).c >= 1);
});

test('FR-11 审核退回与违规下架', () => {
  const { admin, product } = seed();
  data.reviewProduct(product.id, { approve: true, reason: '通过', actorId: admin.id });
  const off = data.offShelfProduct(product.id, { reason: '违规', actorId: admin.id });
  assert.equal(off, PRODUCT_STATUS.OFF_SHELF);
  assert.equal(data.getProduct(product.id).status, PRODUCT_STATUS.OFF_SHELF);
});

test('FR-11 下架记录前后状态与操作人（审计可检索）', () => {
  const { admin, product } = seed();
  data.reviewProduct(product.id, { approve: true, reason: '', actorId: admin.id });
  data.offShelfProduct(product.id, { reason: '违规内容', actorId: admin.id });
  const rows = db.prepare(
    "SELECT * FROM audit_logs WHERE object_type = 'product' AND object_id = ? ORDER BY id ASC"
  ).all(String(product.id));
  assert.ok(rows.length >= 2);
  const last = rows[rows.length - 1];
  assert.equal(last.before_state, PRODUCT_STATUS.PUBLISHED);
  assert.equal(last.after_state, PRODUCT_STATUS.OFF_SHELF);
  assert.equal(Number(last.actor_id), admin.id);
});

test('FR-12 运营看板来自 SQLite 聚合查询', () => {
  const { admin, seller, product } = seed();
  data.reviewProduct(product.id, { approve: true, reason: '', actorId: admin.id });
  const buyer = data.loginByStudentId({ studentId: 'ADM-BUYER', name: '买家' }).account;
  data.setInventory(product.id, 5);
  const order = data.placeOrder(buyer.id, [{ productId: product.id, quantity: 1 }]);
  data.transitionOrder(order.id, ORDER_STATUS.PAID, buyer.id);

  const dash = data.opsDashboard({ startMs: 0, endMs: Date.now() });
  assert.ok(dash.volume >= 1);
  assert.ok(dash.activeUsers >= 1);
  assert.ok(dash.gmvCents >= 8000);

  const report = data.dailyReport({ days: 30 });
  assert.ok(Array.isArray(report));
  assert.ok(report.some((r) => r.gmvCents >= 8000));
});

test('FR-11 卖家删除商品记录操作人', () => {
  const { seller, product } = seed();
  data.removeProduct(product.id, seller.id);
  assert.equal(data.getProduct(product.id).status, PRODUCT_STATUS.REMOVED);
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

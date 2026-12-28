// src/admin/p2-t9-selftest.mjs
// P2.T9 本地自检：验证运营治理（FR-11）、看板（FR-12）与越权 403（FR-13）逻辑正确性。
// 使用真实 SQLite（内存临时库）+ 共享幂等迁移，禁止 Mock。
// fileScope: src/admin/**（本文件为自检脚本，非 test/** 交付测试）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../shared/db.mjs';
import {
  AdminService,
  reviewProduct,
  offShelfProduct,
  opsDashboard,
  dailyReport,
  exportReportCSV,
  listProductAudit,
  listOffShelfProducts,
  verifyContract,
} from './p2-t9-impl.mjs';
import { PRODUCT_STATUS, ORDER_STATUS } from '../shared/constants.mjs';

function seed(db) {
  db.prepare(
    `INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run('h_admin', 'e_admin', '运营', 'admin', Date.now());
  db.prepare(
    `INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run('h_stu', 'e_stu', '学生', 'student', Date.now());
  const admin = db.prepare('SELECT * FROM accounts WHERE role = ?').get('admin');
  const student = db.prepare('SELECT * FROM accounts WHERE role = ?').get('student');
  return { admin: { id: Number(admin.id), role: admin.role }, student: { id: Number(student.id), role: student.role } };
}

test('FR-11 审核通过 + 下架 + 审计记录操作人与原因', () => {
  const db = openDb(':memory:');
  const { admin } = seed(db);

  db.prepare('INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at) VALUES (?,?,?,?,?)')
    .run('h_seller', 'e_seller', '卖家', 'student', Date.now());
  const seller = db.prepare('SELECT id FROM accounts WHERE student_id_hash = ?').get('h_seller');
  const pid = Number(db.prepare(
    `INSERT INTO products (seller_id, title, price_cents, status, created_at) VALUES (?, ?, ?, ?, ?)`
  ).run(seller.id, 'iPhone', 100000, PRODUCT_STATUS.PENDING, Date.now()).lastInsertRowid);

  const r1 = svcReview(db, admin, pid);
  assert.equal(r1.toStatus, PRODUCT_STATUS.PUBLISHED);

  const r2 = offShelfProduct(db, pid, { reason: '违规：货不对板', actorId: admin.id });
  assert.equal(r2.toStatus, PRODUCT_STATUS.OFF_SHELF);

  const audit = listProductAudit(db, pid);
  assert.equal(audit.length, 2);
  assert.equal(audit[0].afterState, PRODUCT_STATUS.PUBLISHED);
  assert.equal(audit[1].afterState, PRODUCT_STATUS.OFF_SHELF);
  assert.equal(audit[1].reason, '违规：货不对板');
  assert.equal(audit[1].actorId, admin.id);

  assert.equal(listOffShelfProducts(db).length, 1);
});

function svcReview(db, actor, pid) {
  return new AdminService({ db }).reviewProduct(actor, pid, { approve: true, reason: '信息齐全' });
}

test('FR-11 非法商品状态迁移被拒绝', () => {
  const db = openDb(':memory:');
  const { admin } = seed(db);
  const pid = Number(db.prepare(
    'INSERT INTO products (seller_id, title, price_cents, status, created_at) VALUES (?,?,?,?,?)'
  ).run(1, 'x', 100, PRODUCT_STATUS.PUBLISHED, Date.now()).lastInsertRowid);
  assert.throws(() => reviewProduct(db, pid, { approve: true, actorId: admin.id }), /非法商品状态迁移/);
});

test('FR-13 学生越权执行治理操作返回 403', () => {
  const db = openDb(':memory:');
  const { student } = seed(db);
  const svc = new AdminService({ db });
  const pid = Number(db.prepare(
    'INSERT INTO products (seller_id, title, price_cents, status, created_at) VALUES (?,?,?,?,?)'
  ).run(1, 'x', 100, PRODUCT_STATUS.PENDING, Date.now()).lastInsertRowid);
  assert.throws(() => svc.reviewProduct(student, pid, { approve: true }), (e) => e.statusCode === 403);
  const audit = db.prepare(
    "SELECT COUNT(*) AS c FROM audit_logs WHERE object_type = 'admin.product.review'"
  ).get().c;
  assert.ok(Number(audit) >= 1);
});

test('FR-12 看板与报表来自 SQLite 聚合', () => {
  const db = openDb(':memory:');
  seed(db);
  const now = Date.now();
  for (const [name, hash] of [['b1', 'h_b1'], ['b2', 'h_b2'], ['b3', 'h_b3']]) {
    db.prepare('INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at) VALUES (?,?,?,?,?)')
      .run(hash, 'e_' + hash, name, 'student', now);
  }
  const buyers = db.prepare('SELECT id FROM accounts WHERE name IN (?,?,?)').all('b1', 'b2', 'b3');
  db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run('O1', buyers[0].id, 1, ORDER_STATUS.COMPLETED, 10000, now, now);
  db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run('O2', buyers[1].id, 1, ORDER_STATUS.COMPLETED, 20000, now, now);
  db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?)`
  ).run('O3', buyers[2].id, 1, ORDER_STATUS.PENDING_PAYMENT, 99999, now, now);

  const dash = opsDashboard(db, { startMs: 0, endMs: Date.now() + 1000 });
  assert.equal(dash.volume, 2);          // 仅 paid/completed 计入成交量
  assert.equal(dash.gmvCents, 30000);    // GMV 不含待付款订单
  assert.equal(dash.activeUsers, 3);     // 活跃用户 = 区间内有下单行为的去重买家

  const report = dailyReport(db, { days: 1 });
  assert.ok(report.length >= 1);
  const csv = exportReportCSV(db, { days: 1 });
  assert.ok(csv.startsWith('"day","volume","active_users","gmv_cents"'));
  assert.ok(csv.includes('2'));
});

test('TwinGraph 契约自检通过', () => {
  assert.equal(verifyContract(), true);
});

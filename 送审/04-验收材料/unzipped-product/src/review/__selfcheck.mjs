// src/review/__selfcheck.mjs
// P2.T8 本地自检：真实 SQLite + 真实评价/投诉行，验证 FR-09 双向评价
// 与 FR-10 投诉工单超时升级。任何断言失败即 process.exit(1)。
// 非 test/** 下的自动化验收用例，仅作为本切片交付前的证据。

import { openDb } from '../shared/db.mjs';
import { ORDER_STATUS } from '../shared/constants.mjs';
import { ErrorCode } from '../shared/error-code.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  migrateReview,
  createReview,
  createComplaint,
  listReviewsByOrder,
  getCreditScore,
  getComplaint,
  escalateOverdueComplaints,
  resolveComplaint,
  REVIEW_RATING,
  CREDIT_DELTA,
  COMPLAINT_TARGET,
} from './p2-t8-impl.mjs';

let failures = 0;
function ok(cond, msg) {
  if (cond) process.stdout.write(`  ok - ${msg}\n`);
  else { failures += 1; process.stderr.write(`  FAIL - ${msg}\n`); }
}

function seedDb(dbPath) {
  const db = openDb(dbPath);
  migrateReview(db);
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
  const product = db.prepare('SELECT id FROM products ORDER BY id DESC LIMIT 1').get();

  const orderInfo = db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, 9900, ?, ?, ?)`
  ).run('ORD-REVIEW-1', buyer.id, seller.id, ORDER_STATUS.COMPLETED, now, now, now);
  const orderId = Number(orderInfo.lastInsertRowid);

  return { db, buyerId: Number(buyer.id), sellerId: Number(seller.id), productId: Number(product.id), orderId };
}

function main() {
  const dir = mkdtempSync(join(tmpdir(), 'review-selfcheck-'));
  const dbPath = join(dir, 'review.db');
  const { db, buyerId, sellerId, productId, orderId } = seedDb(dbPath);
  process.stdout.write('P2.T8 自检：评价与投诉工单\n');

  // --- FR-09 双向评价 ---
  ok(REVIEW_RATING.MIN === 1 && REVIEW_RATING.MAX === 5, '评分范围为 1~5');
  ok(CREDIT_DELTA[5] === 2 && CREDIT_DELTA[1] === -2, '信用分增量映射正确');

  let review = createReview(db, { orderId, reviewerId: buyerId, rating: 5, comment: '卖家很好' });
  ok(review.rating === 5 && review.revieweeId === sellerId, '买家评价卖家成功');

  review = createReview(db, { orderId, reviewerId: sellerId, rating: 4, comment: '买家爽快' });
  ok(review.revieweeId === buyerId, '卖家评价买家成功');

  ok(listReviewsByOrder(db, orderId).length === 2, '同一订单产生两条评价');

  ok(getCreditScore(db, sellerId) === 102, '卖家信用分 100 -> 102（+2）');
  ok(getCreditScore(db, buyerId) === 101, '买家信用分 100 -> 101（+1）');

  // 重复评价必须拒绝
  let dupCode = 0;
  try {
    createReview(db, { orderId, reviewerId: buyerId, rating: 1 });
  } catch (e) { dupCode = e?.code; }
  ok(dupCode === ErrorCode.DUPLICATE_REVIEW, '同一订单同一人重复评价返回 DUPLICATE_REVIEW');

  // 未完成订单不可评价
  const now = Date.now();
  const info2 = db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
     VALUES ('ORD-REVIEW-2', ?, ?, 'paid', 9900, ?, ?)`
  ).run(buyerId, sellerId, now, now);
  const orderId2 = Number(info2.lastInsertRowid);
  let notDoneCode = 0;
  try {
    createReview(db, { orderId: orderId2, reviewerId: buyerId, rating: 3 });
  } catch (e) { notDoneCode = e?.code; }
  ok(notDoneCode === ErrorCode.REVIEW_NOT_ALLOWED, '未完成订单评价返回 REVIEW_NOT_ALLOWED');

  // --- FR-10 投诉工单 ---
  let complaint = createComplaint(db, {
    complainantId: buyerId,
    targetType: COMPLAINT_TARGET.PRODUCT,
    targetId: productId,
    orderId,
    reason: '商品与描述不符',
  });
  ok(complaint.status === 'open' && complaint.targetId === productId, '买家对商品发起投诉成功');
  ok(typeof complaint.slaDeadline === 'number', '工单带 SLA 处理时限');

  complaint = createComplaint(db, {
    complainantId: buyerId,
    targetType: COMPLAINT_TARGET.SELLER,
    targetId: sellerId,
    orderId,
    reason: '卖家态度差',
    slaMs: -1, // 立即过期，用于测试超时升级
  });
  ok(complaint.status === 'open', '买家对卖家发起投诉成功');

  // 非买家投诉必须拒绝
  let fbCode = 0;
  try {
    createComplaint(db, { complainantId: sellerId, targetType: COMPLAINT_TARGET.PRODUCT, targetId: productId, orderId });
  } catch (e) { fbCode = e?.code; }
  ok(fbCode === ErrorCode.FORBIDDEN, '非买家发起投诉返回 FORBIDDEN');

  // 超时自动升级
  const escalatedIds = escalateOverdueComplaints(db, { now: Date.now(), actorId: 999 });
  ok(escalatedIds.length === 1, '超过处理时限的工单被自动升级');
  const escalated = getComplaint(db, escalatedIds[0]);
  ok(escalated.status === 'escalated' && escalated.escalatedAt != null, '升级后状态为 escalated 并记录 escalated_at');

  // 重复调用幂等（不二次升级）
  const again = escalateOverdueComplaints(db, { now: Date.now(), actorId: 999 });
  ok(again.length === 0, '重复超时扫描幂等，不二次升级');

  // 解决工单
  const resolved = resolveComplaint(db, complaint.id, 999, '已处理');
  ok(resolved.status === 'resolved', '工单可被运营管理员解决');

  // 重启恢复：关闭后重开同一文件，评价/投诉数据仍在（NFR-07）
  db.close();
  const db2 = openDb(dbPath);
  migrateReview(db2);
  const persistedReviews = db2.prepare('SELECT COUNT(*) AS c FROM reviews WHERE order_id = ?').get(orderId);
  const persistedComplaints = db2.prepare('SELECT COUNT(*) AS c FROM complaints').get();
  const persistedCredit = db2.prepare('SELECT credit_score FROM accounts WHERE id = ?').get(sellerId);
  ok(Number(persistedReviews.c) === 2, '重启后评价数据仍在');
  ok(Number(persistedComplaints.c) === 2, '重启后投诉数据仍在');
  ok(Number(persistedCredit.credit_score) === 102, '重启后信用分持久化');
  db2.close();
  rmSync(dir, { recursive: true, force: true });

  if (failures > 0) {
    process.stderr.write(`\n自检失败：${failures} 项\n`);
    process.exit(1);
  }
  process.stdout.write('\n自检通过：全部断言通过\n');
}

main();

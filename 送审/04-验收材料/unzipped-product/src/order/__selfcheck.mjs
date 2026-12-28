// src/order/__selfcheck.mjs
// P2.T5 本地自检：真实 SQLite（:memory:）+ 真实订单行，验证六态状态机与非法迁移错误码。
// 非 test/** 下的自动化验收用例，仅作为本切片交付前的证据；任何断言失败即 process.exit(1)。

import { openDb } from '../shared/db.mjs';
import { ORDER_STATUS } from '../shared/constants.mjs';
import { ErrorCode } from '../shared/error-code.mjs';
import {
  canTransition,
  nextStates,
  transitionOrder,
  cancelOrder,
  OrderStateMachine,
} from './p2-t5-impl.mjs';

let failures = 0;
function ok(cond, msg) {
  if (cond) {
    process.stdout.write(`  ok - ${msg}\n`);
  } else {
    failures += 1;
    process.stderr.write(`  FAIL - ${msg}\n`);
  }
}

function seedDb() {
  const db = openDb(':memory:');
  const now = Date.now();
  db.prepare(
    `INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at)
     VALUES (?, ?, ?, 'student', ?)`
  ).run('buyer-hash', 'buyer-enc', '买方', now);
  db.prepare(
    `INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at)
     VALUES (?, ?, ?, 'student', ?)`
  ).run('seller-hash', 'seller-enc', '卖方', now);
  const seller = db.prepare('SELECT id FROM accounts WHERE student_id_hash = ?').get('seller-hash');
  db.prepare(
    `INSERT INTO products (seller_id, title, price_cents, status, created_at)
     VALUES (?, '自检商品', 12300, 'published', ?)`
  ).run(seller.id, now);
  const product = db.prepare('SELECT id FROM products ORDER BY id DESC LIMIT 1').get();
  db.prepare('INSERT INTO inventory (product_id, quantity, reserved) VALUES (?, 3, 0)').run(product.id);
  const buyer = db.prepare('SELECT id FROM accounts WHERE student_id_hash = ?').get('buyer-hash');
  const orderInfo = db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
     VALUES (?, ?, ?, ?, 24600, ?, ?)`
  ).run('ORD-SELFCHECK-1', buyer.id, seller.id, ORDER_STATUS.PENDING_PAYMENT, now, now);
  const orderId = Number(orderInfo.lastInsertRowid);
  db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price_cents) VALUES (?, ?, 2, 12300)')
    .run(orderId, product.id);
  return { db, orderId, productId: product.id };
}

function main() {
  const { db, orderId, productId } = seedDb();

  process.stdout.write('P2.T5 自检：订单六态状态机\n');

  // 六态枚举完整
  const six = [
    ORDER_STATUS.PENDING_PAYMENT,
    ORDER_STATUS.PAID,
    ORDER_STATUS.PENDING_DELIVERY,
    ORDER_STATUS.COMPLETED,
    ORDER_STATUS.AFTER_SALE,
    ORDER_STATUS.CANCELLED,
  ];
  ok(six.every((s) => typeof s === 'string' && s.length > 0), '六态枚举完整');

  // 合法主链路
  ok(canTransition(ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.PAID), '待付款 -> 已付款 合法');
  ok(canTransition(ORDER_STATUS.PAID, ORDER_STATUS.PENDING_DELIVERY), '已付款 -> 待交付 合法');
  ok(canTransition(ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.COMPLETED), '待交付 -> 已完成 合法');
  ok(canTransition(ORDER_STATUS.PAID, ORDER_STATUS.AFTER_SALE), '已付款 -> 售后中 合法');

  // 非法迁移
  ok(!canTransition(ORDER_STATUS.COMPLETED, ORDER_STATUS.CANCELLED), '已完成 -> 已取消 非法');
  ok(!canTransition(ORDER_STATUS.CANCELLED, ORDER_STATUS.PAID), '已取消 -> 已付款 非法');
  ok(!canTransition(ORDER_STATUS.PENDING_PAYMENT, ORDER_STATUS.COMPLETED), '待付款 -> 已完成 非法');
  ok(!canTransition(ORDER_STATUS.PAID, ORDER_STATUS.CANCELLED), '已付款 -> 已取消 非法（应走售后）');

  // nextStates
  ok(nextStates(ORDER_STATUS.COMPLETED).length === 0, '已完成无后续状态');
  ok(nextStates(ORDER_STATUS.AFTER_SALE).includes(ORDER_STATUS.CANCELLED), '售后中可取消');

  // 真实状态机执行：pending_payment -> paid -> pending_delivery -> completed
  let order = transitionOrder(db, orderId, ORDER_STATUS.PAID, 1, '支付成功');
  ok(order.status === ORDER_STATUS.PAID && order.paidAt != null, '迁移到已付款并记录 paid_at');

  order = transitionOrder(db, orderId, ORDER_STATUS.PENDING_DELIVERY, 1, '发货');
  ok(order.status === ORDER_STATUS.PENDING_DELIVERY, '迁移到待交付');

  order = transitionOrder(db, orderId, ORDER_STATUS.COMPLETED, 1, '确认交付');
  ok(order.status === ORDER_STATUS.COMPLETED && order.completedAt != null, '迁移到已完成并记录 completed_at');

  // 非法迁移必须抛 DomainError 且携带稳定错误码
  let threw = false;
  let code = 0;
  try {
    transitionOrder(db, orderId, ORDER_STATUS.CANCELLED, 1, '尝试非法取消');
  } catch (e) {
    threw = true;
    code = e?.code;
  }
  ok(threw, '已完成 -> 已取消 抛出异常');
  ok(code === ErrorCode.INVALID_ORDER_STATE_TRANSITION, '非法迁移返回稳定错误码 INVALID_ORDER_STATE_TRANSITION');

  // 订单不存在错误码
  let notFoundCode = 0;
  try {
    transitionOrder(db, 999999, ORDER_STATUS.PAID, 1);
  } catch (e) {
    notFoundCode = e?.code;
  }
  ok(notFoundCode === ErrorCode.ORDER_NOT_FOUND, '订单不存在返回 ORDER_NOT_FOUND');

  // 售后分支：新建第二个订单走 paid -> after_sale -> cancelled，并校验库存回退
  const now = Date.now();
  const info2 = db.prepare(
    `INSERT INTO orders (order_no, buyer_id, seller_id, status, total_cents, created_at, updated_at)
     VALUES ('ORD-SELFCHECK-2', 1, 2, 'paid', 12300, ?, ?)`
  ).run(now, now);
  const orderId2 = Number(info2.lastInsertRowid);
  db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price_cents) VALUES (?, ?, 1, 12300)')
    .run(orderId2, productId);
  // 该订单占用了 1 件库存
  db.prepare('UPDATE inventory SET reserved = reserved + 1 WHERE product_id = ?').run(productId);
  const beforeReserved = Number(db.prepare('SELECT reserved FROM inventory WHERE product_id = ?').get(productId).reserved);

  let o2 = transitionOrder(db, orderId2, ORDER_STATUS.AFTER_SALE, 1, '申请售后');
  ok(o2.status === ORDER_STATUS.AFTER_SALE, '已付款 -> 售后中 合法迁移');

  o2 = cancelOrder(db, orderId2, 1, '退款后取消');
  ok(o2.status === ORDER_STATUS.CANCELLED, '售后中 -> 已取消 合法迁移');

  const inv = db.prepare('SELECT reserved FROM inventory WHERE product_id = ?').get(productId);
  ok(Number(inv.reserved) === beforeReserved - 1, '取消后恢复预占库存（StockPreoccupy 回退）');

  // 门面类一致性
  const sm = new OrderStateMachine(db);
  ok(sm.canTransition(ORDER_STATUS.PAID, ORDER_STATUS.PENDING_DELIVERY), 'OrderStateMachine.canTransition 一致');
  ok(sm.nextStates(ORDER_STATUS.PENDING_DELIVERY).includes(ORDER_STATUS.AFTER_SALE), 'OrderStateMachine.nextStates 一致');

  db.close();

  if (failures > 0) {
    process.stderr.write(`\n自检失败：${failures} 项\n`);
    process.exit(1);
  }
  process.stdout.write('\n自检通过：全部断言通过\n');
}

main();

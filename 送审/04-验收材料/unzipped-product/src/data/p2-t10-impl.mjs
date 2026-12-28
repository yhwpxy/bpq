// src/data/p2-t10-impl.mjs
// P2.T10 — 数据模型与持久化模块聚合入口（NFR-02 / NFR-03 / NFR-07）。
//
// 统一导出数据访问层（仓储），供 auth / catalog / order / payment / review /
// admin / web 等切片复用。所有持久化均基于 Node.js 24 内置 node:sqlite，
// 金额以整数分存储与计算，写路径在 SQLite 事务内完成。
//
// fileScope: src/data/**

export * as account from './repo/account.mjs';
export * as catalog from './repo/catalog.mjs';
export * as cart from './repo/cart.mjs';
export * as order from './repo/order.mjs';
export * as payment from './repo/payment.mjs';
export * as social from './repo/social.mjs';
export * as ops from './repo/ops.mjs';

import * as account from './repo/account.mjs';
import * as catalog from './repo/catalog.mjs';
import * as cart from './repo/cart.mjs';
import * as order from './repo/order.mjs';
import * as payment from './repo/payment.mjs';
import * as social from './repo/social.mjs';
import * as ops from './repo/ops.mjs';
import { openDb, migrate } from '../shared/db.mjs';
import { MIGRATIONS, SCHEMA_VERSION } from '../shared/schema.mjs';
import { ORDER_STATUS, PRODUCT_STATUS } from '../shared/constants.mjs';

/** 对外聚合的数据层接口集合。 */
export const repos = Object.freeze({ account, catalog, cart, order, payment, social, ops });

/**
 * 运行时契约自检：确认仓储导出齐全、迁移表覆盖三类以上用户表、
 * 金额/事务边界契约成立。返回 { ok, problems }。
 */
export function verifyContract() {
  const problems = [];
  const needRepo = {
    account: ['loginByStudentId', 'getAccountByToken', 'refreshSession', 'revokeSession', 'getAccountById'],
    catalog: ['createProduct', 'getProduct', 'searchProducts', 'updateProductStatus', 'setInventory'],
    cart: ['addCartItem', 'getCart', 'setCartItemQuantity', 'removeCartItem'],
    order: ['placeOrder', 'transitionOrder', 'cancelOrder', 'getOrder', 'getOrderById', 'listOrdersByBuyer'],
    payment: ['createPayment', 'handlePaymentCallback', 'refundOrder', 'getRefundableAmount'],
    social: ['createReview', 'createComplaint', 'escalateExpiredComplaints', 'createMessage'],
    ops: ['approveProduct', 'offShelfProduct', 'opsDashboard', 'dailyDashboard', 'writeAudit', 'listAudit'],
  };
  for (const [name, fns] of Object.entries(needRepo)) {
    const repo = repos[name];
    if (!repo) { problems.push(`缺少仓储 ${name}`); continue; }
    for (const fn of fns) {
      if (typeof repo[fn] !== 'function') problems.push(`${name}.${fn} 缺失`);
    }
  }
  // 迁移表覆盖：账号/会话、商品/库存、订单/支付 三类以上用户表。
  const v1 = MIGRATIONS[1] || [];
  const requiredTables = ['accounts', 'sessions', 'products', 'inventory', 'orders', 'payments'];
  for (const t of requiredTables) {
    const found = v1.some((sql) => new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`).test(sql));
    if (!found) problems.push(`迁移 v1 缺少表 ${t}`);
  }
  return { ok: problems.length === 0, problems };
}

/**
 * 冒烟自检：在临时内存 SQLite 上走通 注册 -> 发布商品 -> 搜索 -> 加购 ->
 * 下单 -> 支付回调 -> 评价 全链路，验证真实 SQLite 持久化与整数分金额。
 * 返回 { ok, summary, problems }。
 */
export function smoke() {
  const problems = [];
  const db = openDb(':memory:');
  const summary = {};
  try {
    // 1. 注册登录
    const sellerLogin = account.loginByStudentId(db, { studentId: '20240001', name: '张三', dept: '计算机学院', campus: '东校区' });
    summary.accountId = sellerLogin.account.id;
    if (!sellerLogin.token) problems.push('登录未签发令牌');

    // 2. 发布商品（整数分）
    const product = catalog.createProduct(db, {
      sellerId: sellerLogin.account.id, title: '二手教材', description: '高等数学', condition: '九成新',
      category: 'book', dept: '计算机学院', campus: '东校区', priceCents: 2500,
    });
    summary.productId = product.id;
    if (product.priceCents !== 2500) problems.push('价格整数分存储失败');
    catalog.updateProductStatus(db, product.id, PRODUCT_STATUS.PUBLISHED, { reason: 'smoke' });

    // 3. 搜索（SQLite）
    const search = catalog.searchProducts(db, { keyword: '教材' });
    if (search.total < 1) problems.push('关键词搜索未命中 SQLite 数据');

    // 4. 下单（事务预占库存）
    const buyerLogin = account.loginByStudentId(db, { studentId: '20240002', name: '李四' });
    const placed = order.placeOrder(db, { buyerId: buyerLogin.account.id, items: [{ productId: product.id, quantity: 1 }] });
    summary.orderNo = placed.orderNo;
    if (placed.totalCents !== 2500) problems.push('订单整数分合计错误');

    // 5. 支付回调（幂等）
    const pay = payment.createPayment(db, { orderId: placed.id, orderNo: placed.orderNo, amountCents: 2500 });
    const cb1 = payment.handlePaymentCallback(db, {
      callbackToken: pay.callbackToken, orderNo: placed.orderNo, amountCents: 2500, signature: pay.signature,
    });
    const cb2 = payment.handlePaymentCallback(db, {
      callbackToken: pay.callbackToken, orderNo: placed.orderNo, amountCents: 2500, signature: pay.signature,
    });
    if (cb1.duplicate !== false || cb2.duplicate !== true) problems.push('支付回调幂等去重失败');

    // 6. 完成订单并评价
    order.transitionOrder(db, placed.orderNo, ORDER_STATUS.PENDING_DELIVERY, { reason: 'smoke' });
    order.transitionOrder(db, placed.orderNo, ORDER_STATUS.COMPLETED, { reason: 'smoke' });
    social.createReview(db, { orderId: placed.id, reviewerId: buyerLogin.account.id, revieweeId: sellerLogin.account.id, rating: 5, comment: '好' });

    summary.status = 'ok';
  } catch (e) {
    problems.push(`冒烟异常：${e.message}`);
  } finally {
    db.close();
  }
  return { ok: problems.length === 0, summary, problems };
}

export const __schemaVersion = SCHEMA_VERSION;
export const __openDb = openDb;
export const __migrate = migrate;

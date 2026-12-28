// src/data/index.mjs
// 数据模型与持久化模块统一入口（P2.T10，覆盖 NFR-02/03/07）。
// 汇总账号/会话、商品/库存/搜索、购物车/订单/状态机、支付/退款、评价/投诉/消息、运营治理。
// fileScope: src/data/**

import * as accounts from './accounts.mjs';
import * as catalog from './catalog.mjs';
import * as orders from './orders.mjs';
import * as payments from './payments.mjs';
import * as reviews from './reviews.mjs';
import * as admin from './admin.mjs';

/** 绑定某个 SQLite DatabaseSync 实例，返回全部数据仓库方法。 */
export function createDataLayer(db) {
  return {
    // 账号 / 会话
    loginByStudentId: (args) => accounts.loginByStudentId(db, args),
    refreshSession: (rt) => accounts.refreshSession(db, rt),
    getAccountByToken: (token) => accounts.getAccountByToken(db, token),
    revokeSession: (token) => accounts.revokeSession(db, token),
    getAccountById: (id) => accounts.getAccountById(db, id),
    toAccountPublic: (id) => accounts.toAccountPublic(db, id),
    // 商品 / 库存 / 搜索
    createProduct: (args) => catalog.createProduct(db, args),
    setInventory: (pid, qty) => catalog.setInventory(db, pid, qty),
    getProduct: (id) => catalog.getProduct(db, id),
    searchProducts: (args) => catalog.searchProducts(db, args),
    setProductStatus: (pid, st) => catalog.setProductStatus(db, pid, st),
    listProducts: (args) => catalog.listProducts(db, args),
    // 购物车 / 订单 / 状态机
    addToCart: (aid, pid, qty) => orders.addToCart(db, aid, pid, qty),
    setCartQuantity: (aid, pid, qty) => orders.setCartQuantity(db, aid, pid, qty),
    getCart: (aid) => orders.getCart(db, aid),
    placeOrder: (buyerId, items, opts) => orders.placeOrder(db, buyerId, items, opts),
    getOrder: (id) => orders.getOrder(db, id),
    getOrderByNo: (no) => orders.getOrderByNo(db, no),
    getOrderItems: (id) => orders.getOrderItems(db, id),
    listOrdersByBuyer: (bid, opts) => orders.listOrdersByBuyer(db, bid, opts),
    transitionOrder: (id, to, actorId, reason) => orders.transitionOrder(db, id, to, actorId, reason),
    cancelOrder: (id, actorId, reason) => orders.cancelOrder(db, id, actorId, reason),
    // 支付 / 退款 / 补偿队列
    computePaymentSignature: (args) => payments.computePaymentSignature(args),
    verifyPaymentSignature: (args) => payments.verifyPaymentSignature(args),
    payCallback: (args) => payments.payCallback(db, args),
    computeRefundableCents: (status, cents) => payments.computeRefundableCents(status, cents),
    refundOrder: (id, actorId, opts) => payments.refundOrder(db, id, actorId, opts),
    listCompensationQueue: () => payments.listCompensationQueue(db),
    retryRefund: (rid, opts) => payments.retryRefund(db, rid, opts),
    // 评价 / 投诉 / 消息
    sendMessage: (oid, sender, content) => reviews.sendMessage(db, oid, sender, content),
    listMessages: (oid) => reviews.listMessages(db, oid),
    createReview: (oid, reviewer, args) => reviews.createReview(db, oid, reviewer, args),
    createComplaint: (cid, args) => reviews.createComplaint(db, cid, args),
    escalateExpiredComplaints: () => reviews.escalateExpiredComplaints(db),
    listComplaints: (args) => reviews.listComplaints(db, args),
    // 运营治理
    reviewProduct: (pid, args) => admin.reviewProduct(db, pid, args),
    offShelfProduct: (pid, args) => admin.offShelfProduct(db, pid, args),
    removeProduct: (pid, actorId) => admin.removeProduct(db, pid, actorId),
    opsDashboard: (args) => admin.opsDashboard(db, args),
    dailyReport: (args) => admin.dailyReport(db, args),
  };
}

export * from './accounts.mjs';
export * from './catalog.mjs';
export * from './orders.mjs';
export * from './payments.mjs';
export * from './reviews.mjs';
export * from './admin.mjs';

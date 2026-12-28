// src/payment/index.mjs
// 支付与退款回调模块统一入口（P2.T6，覆盖 FR-06、FR-07、NFR-03、NFR-07）。
// 提供 createPaymentLayer(db)：将某个 node:sqlite DatabaseSync 实例绑定为支付/退款服务，
// 并在绑定前执行幂等 schema 迁移（migratePayment）。
// fileScope: src/payment/**

import {
  migratePayment,
  computePaymentSignature,
  verifyPaymentSignature,
  payCallback,
  computeRefundableCents,
  refundOrder,
  listCompensationQueue,
  retryRefund,
  getRefund,
  createSandboxGateway,
  PaymentService,
} from './p2-t6-impl.mjs';

/**
 * 绑定支付/退款服务层到指定数据库连接，并在绑定前执行幂等迁移。
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function createPaymentLayer(db) {
  migratePayment(db);
  return {
    // 回调签名（FR-06）
    computePaymentSignature: (args) => computePaymentSignature(args),
    verifyPaymentSignature: (args) => verifyPaymentSignature(args),
    payCallback: (args) => payCallback(db, args),
    // 退款与补偿队列（FR-07）
    computeRefundableCents: (status, cents) => computeRefundableCents(status, cents),
    refundOrder: (orderId, actorId, opts) => refundOrder(db, orderId, actorId, opts),
    listCompensationQueue: () => listCompensationQueue(db),
    retryRefund: (refundId, opts) => retryRefund(db, refundId, opts),
    getRefund: (refundId) => getRefund(db, refundId),
    // 沙箱网关
    createSandboxGateway,
  };
}

export * from './p2-t6-impl.mjs';

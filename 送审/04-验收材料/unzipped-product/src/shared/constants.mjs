// src/shared/constants.mjs
// 领域常量与状态机契约（P1.T1 锁定）
// 统一术语表：EnrollmentTicket、JournalEntry、ReworkLoop、TwinGraph 见工程宪法。

/** 订单状态机六态（FR-05）。 */
export const ORDER_STATUS = Object.freeze({
  PENDING_PAYMENT: 'pending_payment', // 待付款
  PAID: 'paid',                       // 已付款
  PENDING_DELIVERY: 'pending_delivery', // 待交付
  COMPLETED: 'completed',             // 已完成
  AFTER_SALE: 'after_sale',           // 售后中
  CANCELLED: 'cancelled',             // 已取消
});

/**
 * 合法状态迁移表（有向边）。非法迁移必须返回错误码。
 * pending_payment -> paid | cancelled
 * paid -> pending_delivery | after_sale
 * pending_delivery -> completed | after_sale
 * after_sale -> completed | cancelled (退款后取消) | pending_delivery
 */
export const ORDER_TRANSITIONS = Object.freeze({
  [ORDER_STATUS.PENDING_PAYMENT]: [ORDER_STATUS.PAID, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PAID]: [ORDER_STATUS.PENDING_DELIVERY, ORDER_STATUS.AFTER_SALE],
  [ORDER_STATUS.PENDING_DELIVERY]: [ORDER_STATUS.COMPLETED, ORDER_STATUS.AFTER_SALE],
  [ORDER_STATUS.AFTER_SALE]: [ORDER_STATUS.COMPLETED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.COMPLETED]: [],
  [ORDER_STATUS.CANCELLED]: [],
});

/** 角色（FR-13 鉴权）。 */
export const ROLES = Object.freeze({
  STUDENT: 'student',
  ADMIN: 'admin',
});

/** 商品状态（FR-11 审核/下架）。 */
export const PRODUCT_STATUS = Object.freeze({
  PENDING: 'pending',       // 待审核
  PUBLISHED: 'published',   // 已发布
  OFF_SHELF: 'off_shelf',   // 违规下架
  SOLD: 'sold',             // 已售出
  REMOVED: 'removed',       // 卖家删除
});

/** 支付状态（FR-06 幂等）。 */
export const PAYMENT_STATUS = Object.freeze({
  PENDING: 'pending',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
});

/** 退款状态（FR-07 补偿队列）。 */
export const REFUND_STATUS = Object.freeze({
  PENDING: 'pending',
  PROCESSING: 'processing',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed', // 进入补偿队列
});

/** 投诉工单状态（FR-10 超时升级）。 */
export const COMPLAINT_STATUS = Object.freeze({
  OPEN: 'open',
  PROCESSING: 'processing',
  RESOLVED: 'resolved',
  ESCALATED: 'escalated',
});

/** HTTP 业务错误码（FR-05、FR-13 等要求返回错误码）。 */
export const ERROR_CODES = Object.freeze({
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  FORBIDDEN: 'FORBIDDEN',
  UNAUTHORIZED: 'UNAUTHORIZED',
  OUT_OF_STOCK: 'OUT_OF_STOCK',
  DUPLICATE: 'DUPLICATE',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION: 'VALIDATION',
  PAYMENT_SIGNATURE: 'PAYMENT_SIGNATURE',
  REFUND_FAILED: 'REFUND_FAILED',
});

/** 金额精度：所有金额以整数分（cent）存储与计算（NFR-02）。 */
export const CENTS_PER_YUAN = 100;

/** 图片上传限制（FR-02 / 约束）。 */
export const IMAGE_LIMITS = Object.freeze({
  MAX_IMAGES_PER_PRODUCT: 9,
  MAX_IMAGE_BYTES: 5 * 1024 * 1024, // 5 MB
});

/** 会话令牌有效期（毫秒）。 */
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 天

/** 投诉工单默认处理时限（毫秒），超时升级到运营管理员。 */
export const COMPLAINT_SLA_MS = 24 * 60 * 60 * 1000;

export function isValidTransition(from, to) {
  const edges = ORDER_TRANSITIONS[from];
  return Array.isArray(edges) && edges.includes(to);
}

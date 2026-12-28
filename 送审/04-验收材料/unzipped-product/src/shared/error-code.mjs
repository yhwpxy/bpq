// P2.T13 — 共享契约与错误码模块 (NFR-06 结构化可回放日志支持)
// 本模块提供：统一错误码、请求校验、响应封装与结构化日志契约。
// 关键路径（下单、支付、退款）必须记录可回放的结构化日志。
// 金额一律以整数分存储，禁止浮点数参与金额运算。
// fileScope: src/shared/** (本文件为新增实现)

// ---------------------------------------------------------------------------
// 统一错误码表 (业务错误码)
// ---------------------------------------------------------------------------
export const ErrorCode = Object.freeze({
  OK: 0,

  // 通用
  INVALID_ARGUMENT: 1001,
  NOT_FOUND: 1002,
  CONFLICT: 1003,
  UNAUTHORIZED: 1004,
  FORBIDDEN: 1005,

  // 认证 / 会话
  STUDENT_ID_ALREADY_BOUND: 2001,
  INVALID_SESSION_TOKEN: 2002,
  SESSION_EXPIRED: 2003,
  SESSION_REVOKED: 2004,

  // 商品 / 库存
  STOCK_INSUFFICIENT: 3001,
  PRODUCT_NOT_AVAILABLE: 3002,
  IMAGE_TOO_LARGE: 3003,
  IMAGE_COUNT_EXCEEDED: 3004,

  // 订单 / 状态机
  INVALID_ORDER_STATE_TRANSITION: 4001,
  ORDER_NOT_FOUND: 4002,

  // 支付
  PAYMENT_SIGNATURE_INVALID: 5001,
  PAYMENT_DUPLICATE_CALLBACK: 5002,
  PAYMENT_AMOUNT_MISMATCH: 5003,

  // 退款
  REFUND_NOT_ALLOWED: 6001,
  REFUND_AMOUNT_INVALID: 6002,

  // 评价 / 投诉
  DUPLICATE_REVIEW: 7001,
  REVIEW_NOT_ALLOWED: 7002,

  // 审计
  AUDIT_WRITE_FAILED: 8001,
});

// 错误码 -> HTTP 状态映射（用于响应封装，越权返回 403）
export const HttpStatusForErrorCode = Object.freeze({
  [ErrorCode.OK]: 200,
  [ErrorCode.INVALID_ARGUMENT]: 400,
  [ErrorCode.NOT_FOUND]: 404,
  [ErrorCode.CONFLICT]: 409,
  [ErrorCode.UNAUTHORIZED]: 401,
  [ErrorCode.FORBIDDEN]: 403,
  [ErrorCode.STUDENT_ID_ALREADY_BOUND]: 409,
  [ErrorCode.INVALID_SESSION_TOKEN]: 401,
  [ErrorCode.SESSION_EXPIRED]: 401,
  [ErrorCode.SESSION_REVOKED]: 401,
  [ErrorCode.STOCK_INSUFFICIENT]: 409,
  [ErrorCode.PRODUCT_NOT_AVAILABLE]: 409,
  [ErrorCode.IMAGE_TOO_LARGE]: 400,
  [ErrorCode.IMAGE_COUNT_EXCEEDED]: 400,
  [ErrorCode.INVALID_ORDER_STATE_TRANSITION]: 409,
  [ErrorCode.ORDER_NOT_FOUND]: 404,
  [ErrorCode.PAYMENT_SIGNATURE_INVALID]: 400,
  [ErrorCode.PAYMENT_DUPLICATE_CALLBACK]: 200,
  [ErrorCode.PAYMENT_AMOUNT_MISMATCH]: 400,
  [ErrorCode.REFUND_NOT_ALLOWED]: 409,
  [ErrorCode.REFUND_AMOUNT_INVALID]: 400,
  [ErrorCode.DUPLICATE_REVIEW]: 409,
  [ErrorCode.REVIEW_NOT_ALLOWED]: 409,
  [ErrorCode.AUDIT_WRITE_FAILED]: 500,
});

// 错误码 -> 稳定消息（避免向客户端泄露内部细节）
export const ErrorMessage = Object.freeze({
  [ErrorCode.OK]: 'ok',
  [ErrorCode.INVALID_ARGUMENT]: 'invalid argument',
  [ErrorCode.NOT_FOUND]: 'not found',
  [ErrorCode.CONFLICT]: 'conflict',
  [ErrorCode.UNAUTHORIZED]: 'unauthorized',
  [ErrorCode.FORBIDDEN]: 'forbidden',
  [ErrorCode.STUDENT_ID_ALREADY_BOUND]: 'student id already bound',
  [ErrorCode.INVALID_SESSION_TOKEN]: 'invalid session token',
  [ErrorCode.SESSION_EXPIRED]: 'session expired',
  [ErrorCode.SESSION_REVOKED]: 'session revoked',
  [ErrorCode.STOCK_INSUFFICIENT]: 'stock insufficient',
  [ErrorCode.PRODUCT_NOT_AVAILABLE]: 'product not available',
  [ErrorCode.IMAGE_TOO_LARGE]: 'image too large',
  [ErrorCode.IMAGE_COUNT_EXCEEDED]: 'image count exceeded',
  [ErrorCode.INVALID_ORDER_STATE_TRANSITION]: 'invalid order state transition',
  [ErrorCode.ORDER_NOT_FOUND]: 'order not found',
  [ErrorCode.PAYMENT_SIGNATURE_INVALID]: 'payment signature invalid',
  [ErrorCode.PAYMENT_DUPLICATE_CALLBACK]: 'duplicate callback',
  [ErrorCode.PAYMENT_AMOUNT_MISMATCH]: 'payment amount mismatch',
  [ErrorCode.REFUND_NOT_ALLOWED]: 'refund not allowed',
  [ErrorCode.REFUND_AMOUNT_INVALID]: 'refund amount invalid',
  [ErrorCode.DUPLICATE_REVIEW]: 'duplicate review',
  [ErrorCode.REVIEW_NOT_ALLOWED]: 'review not allowed',
  [ErrorCode.AUDIT_WRITE_FAILED]: 'audit write failed',
});

// 领域异常：携带业务错误码，供上层捕获后映射为统一响应
export class DomainError extends Error {
  constructor(code, message) {
    const msg = message ?? ErrorMessage[code] ?? 'unknown error';
    super(msg);
    this.name = 'DomainError';
    this.code = code;
  }
}

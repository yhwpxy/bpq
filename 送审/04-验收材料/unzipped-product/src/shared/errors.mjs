// src/shared/errors.mjs
// 统一业务错误类型，携带错误码与 HTTP 状态码（FR-05 / FR-13）。

import { ERROR_CODES } from './constants.mjs';

const CODE_TO_STATUS = Object.freeze({
  [ERROR_CODES.INVALID_STATE_TRANSITION]: 409,
  [ERROR_CODES.FORBIDDEN]: 403,
  [ERROR_CODES.UNAUTHORIZED]: 401,
  [ERROR_CODES.OUT_OF_STOCK]: 409,
  [ERROR_CODES.DUPLICATE]: 409,
  [ERROR_CODES.NOT_FOUND]: 404,
  [ERROR_CODES.VALIDATION]: 400,
  [ERROR_CODES.PAYMENT_SIGNATURE]: 400,
  [ERROR_CODES.REFUND_FAILED]: 502,
});

export class AppError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = CODE_TO_STATUS[code] ?? 500;
    this.details = details ?? null;
  }
}

export function forbidden(message = '无权访问') {
  return new AppError(ERROR_CODES.FORBIDDEN, message);
}

export function invalidTransition(from, to) {
  return new AppError(
    ERROR_CODES.INVALID_STATE_TRANSITION,
    `非法状态迁移：${from} -> ${to}`
  );
}

export function outOfStock(productId) {
  return new AppError(ERROR_CODES.OUT_OF_STOCK, `库存不足：商品 ${productId}`);
}

export function notFound(message = '资源不存在') {
  return new AppError(ERROR_CODES.NOT_FOUND, message);
}

export function validation(message = '参数校验失败', details) {
  return new AppError(ERROR_CODES.VALIDATION, message, details);
}

export function duplicate(message = '重复操作') {
  return new AppError(ERROR_CODES.DUPLICATE, message);
}

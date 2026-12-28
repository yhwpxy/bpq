// src/shared/p1-t1-impl.mjs
// P1.T1 共享契约聚合入口：统一导出共享常量、模式、工具与契约，
// 供下游并行切片稳定引用，避免接口漂移与合并冲突。

export * as constants from './constants.mjs';
export * as money from './money.mjs';
export * as crypto from './crypto.mjs';
export * as errors from './errors.mjs';
export * as schema from './schema.mjs';
export * as db from './db.mjs';
export * as audit from './audit.mjs';
export * as contracts from './contracts.mjs';
// P2.T13 追加：统一错误码、请求校验、响应封装、结构化关键路径日志。
export * as errorCode from './error-code.mjs';
export * as validate from './validate.mjs';
export * as response from './response.mjs';
export * as logging from './logging.mjs';

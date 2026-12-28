// src/shared/p2-t13-impl.mjs
// P2.T13 — 共享契约与错误码模块（NFR-06 关键路径结构化日志）
//
// 本文件是 P2.T13 切片的对外聚合入口，统一导出：
//   1. 统一错误码（ErrorCode / DomainError / HttpStatusForErrorCode / ErrorMessage）
//   2. 请求校验（validate）
//   3. 响应封装（response）
//   4. 关键路径结构化可回放日志（logging，覆盖下单/支付/退款）
//   5. 接口契约声明与运行时自检（contracts.assertSharedContract）
//
// 所有金额以整数分存储与计算，禁止浮点数参与金额运算（NFR-02）。
// fileScope: src/shared/**

export * as errorCode from './error-code.mjs';
export * as validate from './validate.mjs';
export * as response from './response.mjs';
export * as logging from './logging.mjs';
export * as contracts from './contracts.mjs';
export * as errors from './errors.mjs';
export * as constants from './constants.mjs';

import * as constants from './constants.mjs';
import * as money from './money.mjs';
import * as crypto from './crypto.mjs';
import * as db from './db.mjs';
import * as schema from './schema.mjs';
import * as errors from './errors.mjs';
import * as audit from './audit.mjs';
import * as errorCode from './error-code.mjs';
import * as validate from './validate.mjs';
import * as response from './response.mjs';
import * as logging from './logging.mjs';
import { assertSharedContract } from './contracts.mjs';

/**
 * 运行时契约自检：验证共享模块导出齐全、状态机常量不漂移、
 * 金额工具与结构化日志契约完整。返回 { ok, problems }。
 */
export function verifyContract() {
  const mods = {
    constants, money, crypto, db, schema, errors, audit,
    errorCode, validate, response, logging,
  };
  const result = assertSharedContract(mods);

  // 补充关键路径事件契约（NFR-06）：下单/支付/退款三类事件必须齐全。
  const needEvents = [
    'ORDER_PLACE_START', 'ORDER_PLACE_SUCCESS', 'ORDER_PLACE_FAIL',
    'PAYMENT_CALLBACK_START', 'PAYMENT_CALLBACK_SUCCESS', 'PAYMENT_CALLBACK_DUPLICATE',
    'REFUND_START', 'REFUND_SUCCESS', 'REFUND_FAIL',
  ];
  for (const ev of needEvents) {
    if (typeof logging.LOG_EVENT[ev] !== 'string') {
      result.problems.push(`logging.LOG_EVENT.${ev} 缺失`);
    }
  }

  // 订单状态机六态完整性与迁移表覆盖校验（FR-05）。
  const statuses = Object.values(constants.ORDER_STATUS);
  if (statuses.length !== 6) result.problems.push('订单状态机必须为六态');
  for (const s of statuses) {
    if (!Object.prototype.hasOwnProperty.call(constants.ORDER_TRANSITIONS, s)) {
      result.problems.push(`ORDER_TRANSITIONS 缺少状态 ${s}`);
    }
  }

  result.ok = result.problems.length === 0;
  return result;
}

/**
 * 演示/自检：用可注入 sink 记录一条下单关键路径结构化日志，
 * 验证输出为单行 JSON 且含关联 ID 与整数分金额（可回放）。
 */
export function smokeStructuredLog() {
  const lines = [];
  const lg = new logging.StructuredLogger({ sink: (l) => lines.push(l) });
  const cid = lg.newCorrelationId();
  lg.logOrderPlace({
    orderNo: 'T13-DEMO-0001',
    buyerId: 1,
    items: [{ productId: 9, quantity: 1 }],
    totalCents: 1250,
    status: constants.ORDER_STATUS.PENDING_PAYMENT,
    correlationId: cid,
  });
  lg.logPaymentCallback({ callbackToken: crypto.randomToken(12), orderNo: 'T13-DEMO-0001', amountCents: 1250, correlationId: cid });
  const parsed = lines.map((l) => JSON.parse(l));
  return { lines, parsed, correlationId: cid };
}

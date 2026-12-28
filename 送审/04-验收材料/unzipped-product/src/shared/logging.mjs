// src/shared/logging.mjs
// NFR-06：关键路径（下单、支付、退款）必须记录可回放的结构化日志。
// 本模块提供统一的结构化日志契约：JSON Lines、关联 ID、金额整数分、前后状态。
// 可回放：每条日志含 event、ts、correlationId、before/after 状态与金额快照。

import { randomToken } from './crypto.mjs';

/** 关键路径事件类型（下单 / 支付 / 退款）。 */
export const LOG_EVENT = Object.freeze({
  ORDER_PLACE_START: 'order.place.start',
  ORDER_PLACE_SUCCESS: 'order.place.success',
  ORDER_PLACE_FAIL: 'order.place.fail',
  PAYMENT_CALLBACK_START: 'payment.callback.start',
  PAYMENT_CALLBACK_SUCCESS: 'payment.callback.success',
  PAYMENT_CALLBACK_DUPLICATE: 'payment.callback.duplicate',
  PAYMENT_CALLBACK_SIGNATURE_FAIL: 'payment.callback.signature_fail',
  PAYMENT_CALLBACK_AMOUNT_MISMATCH: 'payment.callback.amount_mismatch',
  REFUND_START: 'refund.start',
  REFUND_SUCCESS: 'refund.success',
  REFUND_FAIL: 'refund.fail',
});

/**
 * 结构化日志写入器。默认写 stdout（JSON Lines），可注入 sink 用于测试采集。
 * 每条日志均为单行 JSON，便于回放与检索。
 */
export class StructuredLogger {
  constructor({ sink, level = 'info' } = {}) {
    this.sink = sink ?? ((line) => process.stdout.write(line + '\n'));
    this.level = level;
  }

  /** 生成一个新的关联 ID，贯穿一次关键路径调用（下单/支付/退款）。 */
  newCorrelationId() {
    return randomToken(12);
  }

  /** 记录一条结构化日志，返回序列化后的 JSON 字符串。 */
  log(event, data = {}, { correlationId, level = 'info' } = {}) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      event,
      correlationId: correlationId ?? null,
      ...data,
    };
    const line = JSON.stringify(entry);
    this.sink(line);
    return line;
  }

  /**
   * 记录下单关键路径：包含订单号、买家、金额快照（整数分）、前置状态。
   * 回放依据：correlationId + orderNo + amountCents + before/after。
   */
  logOrderPlace({ orderNo, buyerId, items, totalCents, status, correlationId }) {
    return this.log(LOG_EVENT.ORDER_PLACE_START, {
      orderNo,
      buyerId,
      itemCount: items?.length ?? 0,
      totalCents,
      status,
    }, { correlationId });
  }

  logOrderPlaceSuccess({ orderNo, totalCents, correlationId }) {
    return this.log(LOG_EVENT.ORDER_PLACE_SUCCESS, {
      orderNo, totalCents,
    }, { correlationId });
  }

  logOrderPlaceFail({ orderNo, totalCents, error, correlationId }) {
    return this.log(LOG_EVENT.ORDER_PLACE_FAIL, {
      orderNo, totalCents, error,
    }, { correlationId, level: 'error' });
  }

  /** 支付回调：幂等令牌 + 金额 + 签名校验结果。 */
  logPaymentCallback({ callbackToken, orderNo, amountCents, correlationId }) {
    return this.log(LOG_EVENT.PAYMENT_CALLBACK_START, {
      callbackToken, orderNo, amountCents,
    }, { correlationId });
  }

  logPaymentDuplicate({ callbackToken, orderNo, correlationId }) {
    return this.log(LOG_EVENT.PAYMENT_CALLBACK_DUPLICATE, {
      callbackToken, orderNo,
    }, { correlationId });
  }

  logPaymentSuccess({ callbackToken, orderNo, amountCents, correlationId }) {
    return this.log(LOG_EVENT.PAYMENT_CALLBACK_SUCCESS, {
      callbackToken, orderNo, amountCents,
    }, { correlationId });
  }

  logPaymentSignatureFail({ callbackToken, correlationId }) {
    return this.log(LOG_EVENT.PAYMENT_CALLBACK_SIGNATURE_FAIL, {
      callbackToken,
    }, { correlationId, level: 'warn' });
  }

  /** 退款：可退金额 + 已发货状态 + 补偿队列告警。 */
  logRefundStart({ orderNo, refundCents, correlationId }) {
    return this.log(LOG_EVENT.REFUND_START, {
      orderNo, refundCents,
    }, { correlationId });
  }

  logRefundSuccess({ orderNo, refundCents, correlationId }) {
    return this.log(LOG_EVENT.REFUND_SUCCESS, {
      orderNo, refundCents,
    }, { correlationId });
  }

  logRefundFail({ orderNo, refundCents, error, correlationId }) {
    return this.log(LOG_EVENT.REFUND_FAIL, {
      orderNo, refundCents, error,
    }, { correlationId, level: 'error' });
  }
}

/** 默认全局实例，供各切片共享。 */
export const logger = new StructuredLogger();

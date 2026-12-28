// src/shared/money.mjs
// 金额工具：所有金额以整数分（cent）存储与计算（NFR-02）。
// 禁止使用浮点数参与金额运算。

import { CENTS_PER_YUAN } from './constants.mjs';

/** 校验整数分，非整数或 NaN 抛错。 */
export function assertIntegerCents(cents, label = 'amount') {
  if (!Number.isInteger(cents) || cents < 0) {
    throw new TypeError(`${label} 必须是 >= 0 的整数分，收到：${cents}`);
  }
  return cents;
}

/** 将“元”字符串（如 "12.34"）精确转换为整数分，避免浮点误差。 */
export function yuanToCents(yuan) {
  if (typeof yuan === 'number') {
    if (!Number.isFinite(yuan)) throw new TypeError('金额必须为有限数值');
    return Math.round(yuan * CENTS_PER_YUAN);
  }
  const s = String(yuan).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) {
    throw new TypeError(`非法金额字符串：${yuan}`);
  }
  const [whole, frac = ''] = s.split('.');
  const cents = Number(whole) * CENTS_PER_YUAN + Number((frac + '00').slice(0, 2));
  return assertIntegerCents(cents, 'amount');
}

/** 整数分加法，返回整数分。 */
export function addCents(a, b) {
  assertIntegerCents(a);
  assertIntegerCents(b);
  return a + b;
}

/** 整数分减法，返回整数分（可为负，用于计算可退金额校验）。 */
export function subCents(a, b) {
  assertIntegerCents(a);
  assertIntegerCents(b);
  return a - b;
}

/** 整数分乘以整数数量，返回整数分。 */
export function mulCents(cents, qty) {
  assertIntegerCents(cents);
  if (!Number.isInteger(qty) || qty < 0) throw new TypeError(`数量必须为非负整数：${qty}`);
  return cents * qty;
}

/** 求和数组内的整数分。 */
export function sumCents(list) {
  return list.reduce((acc, c) => addCents(acc, c), 0);
}

/** 格式化为“元”展示字符串（仅用于展示，不参与运算）。 */
export function formatCents(cents) {
  assertIntegerCents(cents);
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / CENTS_PER_YUAN);
  const frac = String(abs % CENTS_PER_YUAN).padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

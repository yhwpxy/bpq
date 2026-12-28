// src/shared/validate.mjs
// 请求校验契约：统一入参校验，返回规范错误（不抛异常时返回 null，失败返回错误对象）。
// 用于 HTTP 处理器与领域层边界，保证金额整数分、枚举与区间约束在入口即被拦截。

import { AppError, validation } from './errors.mjs';
import { ORDER_STATUS, PRODUCT_STATUS } from './constants.mjs';

/** 校验结果：合法返回 null，否则返回 AppError（VALIDATION）。 */
export function requireString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== 'string' || value.trim().length < min) {
    return validation(`${field} 必须为非空字符串（长度 >= ${min}）`, { field, value });
  }
  if (value.length > max) {
    return validation(`${field} 长度超出上限 ${max}`, { field, value });
  }
  return null;
}

export function requireIntegerCents(value, field) {
  if (!Number.isInteger(value) || value < 0) {
    return validation(`${field} 必须为 >= 0 的整数分`, { field, value });
  }
  return null;
}

/** 可选整数分：缺省视为 null（未提供），提供则必须为合法整数分。 */
export function optionalIntegerCents(value, field) {
  if (value === undefined || value === null || value === '') return null;
  return requireIntegerCents(value, field);
}

export function requirePositiveInt(value, field) {
  if (!Number.isInteger(value) || value <= 0) {
    return validation(`${field} 必须为正整数`, { field, value });
  }
  return null;
}

/** 枚举校验：value 必须属于 allowed 集合。 */
export function requireEnum(value, field, allowed) {
  if (!allowed.includes(value)) {
    return validation(`${field} 取值非法，允许：${allowed.join(', ')}`, { field, value });
  }
  return null;
}

/** 价格区间 [min, max]，单位整数分；缺省则不限。 */
export function validatePriceRange(minCents, maxCents) {
  if (minCents !== undefined && minCents !== null && minCents !== '') {
    const e = optionalIntegerCents(minCents, 'minCents');
    if (e) return e;
  }
  if (maxCents !== undefined && maxCents !== null && maxCents !== '') {
    const e = optionalIntegerCents(maxCents, 'maxCents');
    if (e) return e;
  }
  const lo = minCents === undefined || minCents === null || minCents === '' ? null : minCents;
  const hi = maxCents === undefined || maxCents === null || maxCents === '' ? null : maxCents;
  if (lo !== null && hi !== null && lo > hi) {
    return validation('价格区间下界不能大于上界', { minCents, maxCents });
  }
  return null;
}

/** 关键词字段（FR-15 字段名 keyword）：可选，提供则需为非空字符串。 */
export function validateKeyword(keyword) {
  if (keyword === undefined || keyword === null) return null;
  if (typeof keyword !== 'string') return validation('keyword 必须为字符串', { keyword });
  return null; // 允许空串表示不过滤
}

/** 学号格式：允许数字与字母（校园统一身份认证），长度 4~32。 */
export function validateStudentId(studentId) {
  if (typeof studentId !== 'string' || !/^[A-Za-z0-9]{4,32}$/.test(studentId)) {
    return validation('学号格式非法（4~32 位字母数字）', { field: 'studentId' });
  }
  return null;
}

/** 图片列表校验（FR-02：最多九张，单张不超过 5MB）。 */
export function validateImages(images, { maxCount = 9, maxBytes = 5 * 1024 * 1024 } = {}) {
  if (!Array.isArray(images)) return validation('images 必须为数组', { field: 'images' });
  if (images.length > maxCount) {
    return validation(`图片数量最多 ${maxCount} 张`, { field: 'images', count: images.length });
  }
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const size = typeof img === 'object' && img != null ? img.size ?? img.sizeBytes : null;
    if (size !== undefined && size !== null && size > maxBytes) {
      return validation(`第 ${i + 1} 张图片超过 5MB`, { field: 'images', index: i });
    }
  }
  return null;
}

export function validateOrderStatus(status) {
  return requireEnum(status, 'status', Object.values(ORDER_STATUS));
}

export function validateProductStatus(status) {
  return requireEnum(status, 'status', Object.values(PRODUCT_STATUS));
}

/**
 * 组合多个校验：返回第一个错误（短路），全过返回 null。
 * @param {Array<AppError|null>} results
 */
export function firstError(results) {
  for (const r of results) if (r) return r;
  return null;
}

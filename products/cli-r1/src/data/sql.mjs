/**
 * node:sqlite 小工具：参数归一化（undefined → NULL、boolean → 0/1）与统一执行入口。
 * node:sqlite 的 StatementSync 不接受 undefined / boolean 绑定值，这里统一兜底。
 */

/** 归一化单个绑定参数。 */
export function sqlParam(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

function params(list) {
  return (list ?? []).map(sqlParam);
}

/** 执行写语句，返回 { changes, lastInsertRowid }。 */
export function run(db, sql, ...args) {
  return db.prepare(sql).run(...params(args));
}

/** 查询单行（不存在返回 undefined）。 */
export function get(db, sql, ...args) {
  return db.prepare(sql).get(...params(args));
}

/** 查询多行。 */
export function all(db, sql, ...args) {
  return db.prepare(sql).all(...params(args));
}

/** 查询第一列（不存在返回 undefined）。 */
export function pluck(db, sql, ...args) {
  const row = db.prepare(sql).get(...params(args));
  if (!row) return undefined;
  const keys = Object.keys(row);
  return keys.length ? row[keys[0]] : undefined;
}

/** 对象/字符串 → JSON 文本（null/undefined 原样返回 null）。 */
export function toJsonText(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

/** JSON 文本 → 对象（解析失败返回 null）。 */
export function parseJsonText(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** 构造 IN (?, ?, ...) 占位符；空列表返回 null 由调用方处理。 */
export function placeholders(count) {
  return Array.from({ length: count }, () => '?').join(', ');
}

/**
 * audit_logs 仓储（FR-13 / FR-14）：只追加（INSERT only），按订单号/动作/对象检索。
 * 表上的 BEFORE UPDATE / BEFORE DELETE 触发器会拒绝任何修改或删除。
 */
import { nowIso } from '../shared/index.mjs';
import { inTransaction, withBusyRetry } from './tx.mjs';
import { all, get, run, toJsonText } from './sql.mjs';
import { auditRowToView } from './mappers.mjs';

export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 200;

function normalizeLimit(limit) {
  const n = typeof limit === 'string' && /^\d+$/.test(limit.trim()) ? Number(limit.trim()) : limit;
  if (!Number.isSafeInteger(n) || n < 1) return AUDIT_DEFAULT_LIMIT;
  return Math.min(n, AUDIT_MAX_LIMIT);
}

function pick(entry, camel, snake) {
  if (entry[camel] !== undefined) return entry[camel];
  return entry[snake];
}

/**
 * 追加一条审计记录（不更新、不删除）。可在业务写事务内调用以与业务变更同事务提交。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} entry 支持 camelCase 或 snake_case 字段
 * @returns {object} 审计视图
 */
export function writeAudit(db, entry = {}) {
  const action = pick(entry, 'action', 'action');
  const objectType = pick(entry, 'objectType', 'object_type');
  const createdAt = pick(entry, 'createdAt', 'created_at') ?? nowIso();
  if (!action || typeof action !== 'string') throw new TypeError('writeAudit 需要 action');
  if (!objectType || typeof objectType !== 'string') throw new TypeError('writeAudit 需要 objectType');
  const actorId = pick(entry, 'actorId', 'actor_id') ?? null;
  const actorRole = pick(entry, 'actorRole', 'actor_role') ?? null;
  const objectId = pick(entry, 'objectId', 'object_id') ?? null;
  const orderNo = pick(entry, 'orderNo', 'order_no') ?? null;
  const beforeState = toJsonText(pick(entry, 'beforeState', 'before_state'));
  const afterState = toJsonText(pick(entry, 'afterState', 'after_state'));
  const reason = pick(entry, 'reason', 'reason') ?? null;
  const ip = pick(entry, 'ip', 'ip') ?? null;

  const execute = () => {
    const result = run(
      db,
      `INSERT INTO audit_logs
         (actor_id, actor_role, action, object_type, object_id, order_no, before_state, after_state, reason, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      actorId, actorRole, action, objectType, objectId, orderNo, beforeState, afterState, reason, ip, createdAt,
    );
    const row = get(db, 'SELECT * FROM audit_logs WHERE id = ?', result.lastInsertRowid);
    return auditRowToView(row);
  };
  // 事务内直接执行（BUSY 由外层事务统一回滚/重试）；自动提交模式下对 BUSY 做有限重试。
  return inTransaction(db) ? execute() : withBusyRetry(execute);
}

/**
 * 倒序检索审计日志（默认 50、最大 200）；`orderNo` 为精确匹配，命中 (order_no, created_at) 索引。
 * @param {{ orderNo?: string, action?: string, objectType?: string, objectId?: string, limit?: number | string }} [filters]
 */
export function listAuditLogs(db, filters = {}) {
  const where = [];
  const params = [];
  const orderNo = filters.orderNo ?? filters.order_no;
  const action = filters.action;
  const objectType = filters.objectType ?? filters.object_type;
  const objectId = filters.objectId ?? filters.object_id;
  if (orderNo !== undefined && orderNo !== null && String(orderNo) !== '') {
    where.push('order_no = ?');
    params.push(String(orderNo));
  }
  if (action !== undefined && action !== null && String(action) !== '') {
    where.push('action = ?');
    params.push(String(action));
  }
  if (objectType !== undefined && objectType !== null && String(objectType) !== '') {
    where.push('object_type = ?');
    params.push(String(objectType));
  }
  if (objectId !== undefined && objectId !== null && String(objectId) !== '') {
    where.push('object_id = ?');
    params.push(String(objectId));
  }
  const limit = normalizeLimit(filters.limit);
  const sql = `SELECT * FROM audit_logs${where.length ? ` WHERE ${where.join(' AND ')}` : ''}
               ORDER BY created_at DESC, id DESC LIMIT ?`;
  return all(db, sql, ...params, limit).map(auditRowToView);
}

/** 统计满足条件的审计行数（测试/看板用）。 */
export function countAuditLogs(db, filters = {}) {
  const where = [];
  const params = [];
  if (filters.orderNo) { where.push('order_no = ?'); params.push(String(filters.orderNo)); }
  if (filters.action) { where.push('action = ?'); params.push(String(filters.action)); }
  const row = get(db, `SELECT COUNT(*) AS total FROM audit_logs${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`, ...params);
  return Number(row?.total ?? 0);
}

export const audit = Object.freeze({
  writeAudit, listAuditLogs, countAuditLogs, AUDIT_DEFAULT_LIMIT, AUDIT_MAX_LIMIT,
});

export default audit;

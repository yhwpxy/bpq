/**
 * complaints 仓储与服务（FR-10 / FR-12）：投诉工单持久化、SLA 超时自动升级、管理员处理。
 * 所有状态迁移经 shared/complaint.mjs 状态机校验；升级/处理与审计写入同一写事务。
 */
import {
  AppError, COMPLAINT, COMPLAINT_STATUS, ERROR_CODES, assertComplaintTransition, buildEscalationPatch,
  computeSlaDueAt, durationMs, newId, nowIso, toEpochMs,
} from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { writeAudit } from './audit.mjs';
import { all, get, run } from './sql.mjs';
import { complaintRowToView } from './mappers.mjs';
import { findById as findOrderById } from './orders.mjs';
import { findById as findUserById } from './users.mjs';

export function findById(db, id) {
  return get(db, 'SELECT * FROM complaints WHERE id = ?', id);
}

export function listByUser(db, complainantId) {
  return all(db, 'SELECT * FROM complaints WHERE complainant_id = ? ORDER BY created_at DESC, id DESC', complainantId)
    .map(complaintRowToView);
}

export function listAll(db, { status } = {}) {
  const rows = status
    ? all(db, 'SELECT * FROM complaints WHERE status = ? ORDER BY created_at DESC, id DESC', status)
    : all(db, 'SELECT * FROM complaints ORDER BY created_at DESC, id DESC');
  return rows.map(complaintRowToView);
}

/**
 * 创建投诉工单（status='open'，slaDueAt = now + slaMs）。
 * @param {{ complainantId: string, targetType: 'product' | 'seller', productId?: string, sellerId?: string,
 *   orderId?: string | null, reason: string, slaMs?: number, complaintSlaMs?: number,
 *   actorRole?: string, ip?: string | null, now?: string }} input
 */
export function createComplaint(db, input = {}) {
  const complainantId = input.complainantId ?? input.complainant_id;
  if (!complainantId) throw new TypeError('createComplaint 需要 complainantId');
  const targetType = input.targetType ?? input.target_type;
  if (!COMPLAINT.TARGET_TYPES.includes(targetType)) {
    throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TARGET, '投诉对象类型必须为 product 或 seller', {
      details: { field: 'targetType', allowed: [...COMPLAINT.TARGET_TYPES] },
    });
  }
  const rawReason = input.reason;
  const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
  if (!reason || reason.length > COMPLAINT.REASON_MAX) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `投诉原因长度必须在 1-${COMPLAINT.REASON_MAX} 之间`, {
      details: { field: 'reason', max: COMPLAINT.REASON_MAX },
    });
  }
  const now = input.now ?? nowIso();
  const slaMs = Number(input.slaMs ?? input.complaintSlaMs);
  const slaDueAt = computeSlaDueAt(
    now,
    Number.isFinite(slaMs) && slaMs > 0 ? slaMs : COMPLAINT.DEFAULT_SLA_HOURS * 3_600_000,
  );
  const productId = input.productId ?? input.targetProductId ?? input.target_product_id ?? null;
  const sellerId = input.sellerId ?? input.targetSellerId ?? input.target_seller_id ?? null;
  const orderIdInput = input.orderId ?? input.order_id ?? null;

  return withWriteTransaction(db, (tx) => {
    const complainant = findUserById(tx, complainantId);
    if (!complainant) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, '投诉人账号不存在', { details: { field: 'complainantId' } });
    }
    let targetProductId = null;
    let targetSellerId = null;
    if (targetType === 'product') {
      const product = productId ? get(tx, 'SELECT id, seller_id FROM products WHERE id = ?', productId) : null;
      if (!product) {
        throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TARGET, '投诉商品不存在', { details: { field: 'productId' } });
      }
      targetProductId = product.id;
    } else {
      const seller = sellerId ? findUserById(tx, sellerId) : null;
      if (!seller) {
        throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TARGET, '投诉卖家不存在', { details: { field: 'sellerId' } });
      }
      targetSellerId = seller.id;
    }
    let order = null;
    if (orderIdInput) {
      order = findOrderById(tx, orderIdInput);
      if (!order) {
        throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TARGET, '关联订单不存在', { details: { field: 'orderId' } });
      }
    }
    const id = newId('cmp');
    run(
      tx,
      `INSERT INTO complaints (id, complainant_id, target_type, target_product_id, target_seller_id, order_id, reason,
         status, sla_due_at, escalated_at, handled_by, resolution, resolved_at, handling_duration_ms, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
      id, complainantId, targetType, targetProductId, targetSellerId, order?.id ?? null, reason,
      COMPLAINT_STATUS.OPEN, slaDueAt, now, now,
    );
    writeAudit(tx, {
      actorId: complainantId,
      actorRole: input.actorRole ?? complainant.role ?? 'student',
      action: 'complaint.created',
      objectType: 'complaint',
      objectId: id,
      orderNo: order?.order_no ?? null,
      beforeState: null,
      afterState: {
        status: COMPLAINT_STATUS.OPEN, targetType, targetProductId, targetSellerId,
        orderId: order?.id ?? null, slaDueAt, reason,
      },
      ip: input.ip ?? null,
      createdAt: now,
    });
    return complaintRowToView(findById(tx, id));
  });
}

/**
 * 扫描并升级超时工单（open/processing、未升级、sla_due_at ≤ now → escalated），逐条写 complaint.escalated 审计。
 * @returns {Array<{ complaint: object, previousStatus: string, slaDueAt: string, escalatedAt: string, orderNo: string | null }>}
 */
export function escalateOverdueComplaints(db, { now = nowIso(), ip = null } = {}) {
  const nowMs = toEpochMs(now);
  return withWriteTransaction(db, (tx) => {
    const rows = all(
      tx,
      `SELECT c.*, o.order_no AS joined_order_no FROM complaints c
       LEFT JOIN orders o ON o.id = c.order_id
       WHERE c.status IN ('open', 'processing') AND c.escalated_at IS NULL AND c.sla_due_at <= ?
       ORDER BY c.sla_due_at ASC, c.id ASC`,
      now,
    );
    const escalated = [];
    for (const row of rows) {
      const patch = buildEscalationPatch(row, nowMs);
      if (!patch) continue;
      const result = run(
        tx,
        `UPDATE complaints SET status = ?, escalated_at = ?, updated_at = ?
         WHERE id = ? AND status IN ('open', 'processing') AND escalated_at IS NULL`,
        COMPLAINT_STATUS.ESCALATED, now, now, row.id,
      );
      if (result.changes !== 1) continue;
      const orderNo = row.joined_order_no ?? row.order_no ?? null;
      writeAudit(tx, {
        actorId: null,
        actorRole: 'system',
        action: 'complaint.escalated',
        objectType: 'complaint',
        objectId: row.id,
        orderNo,
        beforeState: { status: row.status, slaDueAt: row.sla_due_at },
        afterState: { status: COMPLAINT_STATUS.ESCALATED, escalatedAt: now, slaDueAt: row.sla_due_at },
        reason: 'SLA_TIMEOUT',
        ip,
        createdAt: now,
      });
      escalated.push({
        complaint: complaintRowToView(findById(tx, row.id)),
        previousStatus: row.status,
        slaDueAt: row.sla_due_at,
        escalatedAt: now,
        orderNo,
      });
    }
    return escalated;
  });
}

/**
 * 管理员处理工单（resolved | rejected）：写 handled_by / resolution / resolved_at / handling_duration_ms 与审计。
 */
export function resolveComplaint(db, input = {}) {
  const complaintId = input.complaintId ?? input.id;
  if (!complaintId) throw new TypeError('resolveComplaint 需要 complaintId');
  const rawResolution = input.resolution;
  const resolution = typeof rawResolution === 'string' ? rawResolution.trim() : '';
  if (!resolution) {
    throw new AppError(ERROR_CODES.COMPLAINT_RESOLUTION_REQUIRED, '必须填写处理结果', { details: { field: 'resolution' } });
  }
  if (resolution.length > COMPLAINT.RESOLUTION_MAX) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `处理结果不能超过 ${COMPLAINT.RESOLUTION_MAX} 字`, {
      details: { field: 'resolution', max: COMPLAINT.RESOLUTION_MAX },
    });
  }
  const targetStatus = input.status ?? COMPLAINT_STATUS.RESOLVED;
  if (targetStatus !== COMPLAINT_STATUS.RESOLVED && targetStatus !== COMPLAINT_STATUS.REJECTED) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, '处理结果状态只能为 resolved 或 rejected', {
      details: { field: 'status', allowed: [COMPLAINT_STATUS.RESOLVED, COMPLAINT_STATUS.REJECTED] },
    });
  }
  const now = input.now ?? nowIso();

  return withWriteTransaction(db, (tx) => {
    const row = findById(tx, complaintId);
    if (!row) throw new AppError(ERROR_CODES.COMPLAINT_NOT_FOUND, '投诉工单不存在', { details: { complaintId } });
    assertComplaintTransition(row.status, targetStatus);
    const duration = durationMs(row.created_at, now);
    const result = run(
      tx,
      `UPDATE complaints SET status = ?, handled_by = ?, resolution = ?, resolved_at = ?, handling_duration_ms = ?, updated_at = ?
       WHERE id = ? AND status = ?`,
      targetStatus, input.adminId ?? null, resolution, now, duration, now, row.id, row.status,
    );
    if (result.changes !== 1) {
      throw new AppError(ERROR_CODES.COMPLAINT_INVALID_TRANSITION, '工单状态已变化，请刷新后重试', { details: { complaintId } });
    }
    const order = row.order_id ? findOrderById(tx, row.order_id) : null;
    const audit = writeAudit(tx, {
      actorId: input.adminId ?? null,
      actorRole: input.actorRole ?? 'admin',
      action: 'complaint.resolved',
      objectType: 'complaint',
      objectId: row.id,
      orderNo: order?.order_no ?? null,
      beforeState: { status: row.status },
      afterState: { status: targetStatus, resolution, handlingDurationMs: duration, resolvedAt: now },
      reason: input.reason ?? null,
      ip: input.ip ?? null,
      createdAt: now,
    });
    return {
      complaint: complaintRowToView(findById(tx, row.id)),
      from: row.status,
      to: targetStatus,
      auditId: audit.id,
      orderNo: order?.order_no ?? null,
    };
  });
}

export const complaints = Object.freeze({
  findById, listByUser, listAll, createComplaint, escalateOverdueComplaints, resolveComplaint,
});

export default complaints;

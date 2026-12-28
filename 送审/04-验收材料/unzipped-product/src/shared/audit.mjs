// src/shared/audit.mjs
// 追加式审计日志（FR-14 / FR-13）。只允许追加，记录操作人、对象、前后状态与时间。

/**
 * 追加一条审计记录。
 * @param {object} db node:sqlite DatabaseSync 实例
 * @param {object} entry { actorId, objectType, objectId, orderNo?, beforeState?, afterState?, reason? }
 */
export function appendAudit(db, entry) {
  const stmt = db.prepare(
    `INSERT INTO audit_logs
       (actor_id, object_type, object_id, order_no, before_state, after_state, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const info = stmt.run(
    entry.actorId ?? null,
    entry.objectType,
    String(entry.objectId),
    entry.orderNo ?? null,
    entry.beforeState ?? null,
    entry.afterState ?? null,
    entry.reason ?? null,
    Date.now()
  );
  return Number(info.lastInsertRowid);
}

/** 按订单号检索审计记录（FR-14）。 */
export function listAuditByOrder(db, orderNo) {
  return db
    .prepare(
      `SELECT id, actor_id, object_type, object_id, before_state, after_state, reason, created_at
       FROM audit_logs WHERE order_no = ? ORDER BY id ASC`
    )
    .all(orderNo);
}

/** 结构化关键路径日志（NFR-06）：下单/支付/退款可回放。 */
export function structuredLog(entry) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level: entry.level ?? 'info',
    event: entry.event,
    ...entry.data,
  });
  // 写 stdout，便于日志采集回放。
  process.stdout.write(line + '\n');
  return line;
}

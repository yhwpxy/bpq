// src/data/repo/tx.mjs
// 嵌套安全的 SQLite 事务助手（NFR-03）。
// 领域函数常互相调用（如支付回调内部迁移订单状态、评价内部更新信用分），
// 若各自盲目 BEGIN 会触发「事务内不能再开事务」错误。本助手用
// 顶层 BEGIN IMMEDIATE + 嵌套 SAVEPOINT 实现可重入事务边界。

const depthMap = new WeakMap();
let savepointSeq = 0;

/** 判断数据库连接当前是否已处于本助手管理的事务中。 */
export function inTx(db) {
  return (depthMap.get(db) ?? 0) > 0;
}

/**
 * 在事务内执行 fn(db)。支持嵌套：
 *  - 顶层：BEGIN IMMEDIATE ... COMMIT / ROLLBACK
 *  - 嵌套：SAVEPOINT ... RELEASE / ROLLBACK TO
 * 返回 fn 的返回值；抛出异常时回滚到对应边界。
 */
export function withTx(db, fn) {
  const depth = depthMap.get(db) ?? 0;
  if (depth === 0) {
    depthMap.set(db, 1);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      depthMap.set(db, 0);
    }
  }
  // 嵌套：使用 SAVEPOINT。
  const sp = `sp_${++savepointSeq}_${Date.now().toString(36)}`;
  depthMap.set(db, depth + 1);
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const result = fn(db);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    return result;
  } catch (e) {
    db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    throw e;
  } finally {
    depthMap.set(db, depth);
  }
}

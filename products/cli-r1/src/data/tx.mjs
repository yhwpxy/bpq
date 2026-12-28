/**
 * SQLite 写事务助手（NFR-03）。
 *
 * - `withWriteTransaction(db, fn)`：顶层以 `BEGIN IMMEDIATE` 开启写事务（立即取得写锁，避免读后升级写导致的
 *   SQLITE_BUSY 死锁），`fn(db)` 同步执行；成功 `COMMIT` 并返回结果，抛错 `ROLLBACK` 后原样抛出；
 *   仅对 `SQLITE_BUSY / SQLITE_LOCKED` 做有限退避重试，耗尽后抛 `AppError(DB_BUSY)`（503）。
 * - 嵌套调用（同一连接）自动降级为 `SAVEPOINT`，内外层一起提交/回滚；也兼容调用方手工开启的外部事务。
 * - 不使用任何进程级全局锁/互斥量：并发正确性完全由 SQLite 的 BEGIN IMMEDIATE、条件更新与唯一约束保证。
 */
import { AppError, ERROR_CODES } from '../shared/index.mjs';

/** 每个连接的事务状态（仅记录嵌套深度与 savepoint 序号，不承载任何业务状态）。 */
const states = new WeakMap();

function stateOf(db) {
  let state = states.get(db);
  if (!state) {
    state = { depth: 0, seq: 0 };
    states.set(db, state);
  }
  return state;
}

/** 是否为可重试的 SQLITE_BUSY / SQLITE_LOCKED 族错误（含扩展码）。 */
export function isBusyError(error) {
  if (!error) return false;
  const errcode = Number(error.errcode);
  if (Number.isInteger(errcode) && ((errcode & 0xff) === 5 || (errcode & 0xff) === 6)) return true;
  const text = `${error.errstr ?? ''} ${error.message ?? ''}`;
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked|database schema is locked/i.test(text);
}

/** 是否为约束冲突（UNIQUE / PRIMARY KEY / CHECK / FOREIGN KEY / NOT NULL）。 */
export function isConstraintError(error) {
  if (!error) return false;
  const errcode = Number(error.errcode);
  if (Number.isInteger(errcode) && (errcode & 0xff) === 19) return true;
  const text = String(error.message ?? '');
  return /SQLITE_CONSTRAINT|UNIQUE constraint failed|PRIMARY KEY constraint failed|CHECK constraint failed|FOREIGN KEY constraint failed|NOT NULL constraint failed/i.test(text);
}

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

/** 同步退避（不阻塞事件循环之外的其他连接/进程；仅用于 SQLITE_BUSY 的短暂等待）。 */
export function sleepSync(ms) {
  if (ms > 0) Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
}

const DEFAULT_RETRY = Object.freeze({ maxAttempts: 6, baseDelayMs: 5, maxDelayMs: 100 });

function backoffDelay(attempt, { baseDelayMs, maxDelayMs }) {
  const base = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(base / 2)));
  return base + jitter;
}

/** 当前连接是否处于事务中（含外部手工开启的事务与嵌套 savepoint）。 */
export function inTransaction(db) {
  if (!db) return false;
  if ((states.get(db)?.depth ?? 0) > 0) return true;
  return db.isTransaction === true;
}

/**
 * 对可能遇到 SQLITE_BUSY 的操作做有限退避重试；非 BUSY 错误原样抛出，耗尽后抛 DB_BUSY（503）。
 * @template T
 * @param {(attempt: number) => T} fn
 * @param {{ maxAttempts?: number, baseDelayMs?: number, maxDelayMs?: number }} [options]
 * @returns {T}
 */
export function withBusyRetry(fn, options = {}) {
  if (typeof fn !== 'function') throw new TypeError('withBusyRetry 需要函数参数');
  const config = { ...DEFAULT_RETRY, ...options };
  const maxAttempts = Math.max(1, Number.isSafeInteger(config.maxAttempts) ? config.maxAttempts : DEFAULT_RETRY.maxAttempts);
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return fn(attempt);
    } catch (error) {
      if (!isBusyError(error)) throw error;
      lastError = error;
      if (attempt < maxAttempts) sleepSync(backoffDelay(attempt, config));
    }
  }
  throw new AppError(ERROR_CODES.DB_BUSY, '数据库繁忙，写事务重试已耗尽，请稍后重试', {
    details: { attempts: maxAttempts },
    cause: lastError,
  });
}

function assertThenableSync(result, method) {
  if (result && typeof result.then === 'function') {
    throw new TypeError(`${method} 的回调必须同步执行（禁止在 SQLite 事务中 await）`);
  }
}

function runWithSavepoint(db, fn, state) {
  const name = `sp_${++state.seq}`;
  db.exec(`SAVEPOINT ${name}`);
  state.depth += 1;
  try {
    const result = fn(db);
    assertThenableSync(result, 'withWriteTransaction');
    db.exec(`RELEASE ${name}`);
    return result;
  } catch (error) {
    try { db.exec(`ROLLBACK TO ${name}`); } catch { /* 事务可能已被 SQLite 自动回滚 */ }
    try { db.exec(`RELEASE ${name}`); } catch { /* 同上 */ }
    throw error;
  } finally {
    state.depth -= 1;
  }
}

/**
 * 在 `BEGIN IMMEDIATE` 写事务内同步执行 `fn(db)`。
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {(db: import('node:sqlite').DatabaseSync) => T} fn
 * @param {{ maxAttempts?: number, baseDelayMs?: number, maxDelayMs?: number }} [options]
 * @returns {T}
 */
export function withWriteTransaction(db, fn, options = {}) {
  if (!db || typeof db.exec !== 'function' || typeof db.prepare !== 'function') {
    throw new TypeError('withWriteTransaction(db, fn) 需要 node:sqlite DatabaseSync 实例');
  }
  if (typeof fn !== 'function') throw new TypeError('withWriteTransaction 的第二个参数必须为函数');
  const state = stateOf(db);
  if (state.depth > 0 || db.isTransaction === true) return runWithSavepoint(db, fn, state);

  return withBusyRetry(() => {
    db.exec('BEGIN IMMEDIATE');
    state.depth = 1;
    let result;
    try {
      result = fn(db);
      assertThenableSync(result, 'withWriteTransaction');
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* 事务可能已由 SQLite 自动回滚 */ }
      throw error;
    } finally {
      state.depth = 0;
    }
    return result;
  }, options);
}

/** 事务别名：只读场景可读性更好（仍是普通 SQLite 语句执行，不占用写锁）。 */
export function withRead(fn) {
  return fn();
}

export { withWriteTransaction as transaction };

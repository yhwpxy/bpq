/**
 * sessions 仓储（FR-01 / NFR-07）：只保存 sha256(token)（`token_hash` UNIQUE），支持校验、刷新轮换与撤销。
 * 全部状态在 SQLite 中，服务重启后同一 token 的校验/刷新/撤销结果一致。
 */
import { computeSessionExpiry, generateSessionToken, hashSessionToken, newId, nowIso } from '../shared/index.mjs';
import { all, get, run } from './sql.mjs';

export function findById(db, id) {
  return get(db, 'SELECT * FROM sessions WHERE id = ?', id);
}

export function findByTokenHash(db, tokenHash) {
  return get(db, 'SELECT * FROM sessions WHERE token_hash = ?', tokenHash);
}

export function listByUser(db, userId) {
  return all(db, 'SELECT * FROM sessions WHERE user_id = ? ORDER BY created_at DESC, id DESC', userId);
}

/**
 * 新建会话行。`tokenHash` 必须是 hashSessionToken(token)，明文令牌绝不入库。
 * @param {{ id?: string, userId?: string, user_id?: string, tokenHash?: string, token_hash?: string,
 *   createdAt?: string, expiresAt?: string, lastSeenAt?: string | null, revokedAt?: string | null,
 *   rotatedTo?: string | null, userAgent?: string | null }} input
 */
export function insertSession(db, input = {}) {
  const id = input.id ?? newId('ses');
  const userId = input.userId ?? input.user_id;
  const tokenHash = input.tokenHash ?? input.token_hash;
  const expiresAt = input.expiresAt ?? input.expires_at;
  const createdAt = input.createdAt ?? input.created_at ?? nowIso();
  if (!userId) throw new TypeError('insertSession 需要 userId');
  if (!tokenHash) throw new TypeError('insertSession 需要 tokenHash');
  if (!expiresAt) throw new TypeError('insertSession 需要 expiresAt');
  run(
    db,
    `INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, last_seen_at, revoked_at, rotated_to, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    userId,
    tokenHash,
    createdAt,
    expiresAt,
    input.lastSeenAt ?? input.last_seen_at ?? createdAt,
    input.revokedAt ?? input.revoked_at ?? null,
    input.rotatedTo ?? input.rotated_to ?? null,
    input.userAgent ?? input.user_agent ?? null,
  );
  return findById(db, id);
}

/**
 * 为用户签发新会话：生成不透明令牌，仅把 sha256(token) 写入 sessions，返回明文 token 一次给调用方。
 * @param {{ userId: string, ttlMs?: number, nowMs?: number, userAgent?: string | null }} input
 * @returns {{ session: object, token: string, tokenHash: string, expiresAt: string }}
 */
export function createSession(db, input = {}) {
  const userId = input.userId ?? input.user_id;
  if (!userId) throw new TypeError('createSession 需要 userId');
  const token = generateSessionToken();
  const tokenHash = hashSessionToken(token);
  const ttlMs = Number.isSafeInteger(input.ttlMs) && input.ttlMs > 0 ? input.ttlMs : undefined;
  const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const expiresAt = input.expiresAt ?? computeSessionExpiry(nowMs, ttlMs);
  const session = insertSession(db, {
    userId, tokenHash, expiresAt, createdAt: nowIso(nowMs), lastSeenAt: nowIso(nowMs), userAgent: input.userAgent ?? null,
  });
  return { session, token, tokenHash, expiresAt };
}

/** 仅更新未撤销会话的 last_seen_at。 */
export function touchSession(db, id, at = nowIso()) {
  return run(db, 'UPDATE sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL', at, id).changes;
}

/**
 * 撤销会话（刷新轮换或登出）：已撤销的行不会被覆盖（保留首次 revoked_at / rotated_to）。
 * @returns {boolean} 是否由本次调用撤销
 */
export function revokeSession(db, id, { revokedAt = nowIso(), rotatedTo = null } = {}) {
  const result = run(
    db,
    'UPDATE sessions SET revoked_at = ?, rotated_to = COALESCE(?, rotated_to) WHERE id = ? AND revoked_at IS NULL',
    revokedAt,
    rotatedTo,
    id,
  );
  return result.changes === 1;
}

/** 撤销某用户全部有效会话（可选保留当前会话）。 */
export function revokeAllForUser(db, userId, { revokedAt = nowIso(), exceptSessionId = null } = {}) {
  if (exceptSessionId) {
    return run(
      db,
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?',
      revokedAt, userId, exceptSessionId,
    ).changes;
  }
  return run(db, 'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', revokedAt, userId).changes;
}

/** 清理“已撤销且已过期”的历史会话行（保留未撤销的过期行用于区分 EXPIRED 与 INVALID）。 */
export function purgeExpired(db, now = nowIso()) {
  return run(db, 'DELETE FROM sessions WHERE expires_at <= ? AND revoked_at IS NOT NULL', now).changes;
}

export const sessions = Object.freeze({
  findById, findByTokenHash, listByUser, insertSession, createSession, touchSession, revokeSession,
  revokeAllForUser, purgeExpired,
});

export default sessions;

// src/data/accounts.mjs
// 数据模型与持久化：账号与会话仓库（FR-01 / NFR-07）。
// 学号/手机号敏感字段加密存储（NFR-04），会话令牌带签名且持久化，可撤销、可重启恢复。
// fileScope: src/data/**

import { encryptField, decryptField, hashField, signToken, verifyToken, randomToken } from '../shared/crypto.mjs';
import { SESSION_TTL_MS, ROLES } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';

/** 脱敏展示：仅保留末 4 位。 */
export function maskStudentId(studentId) {
  if (!studentId) return '';
  const s = String(studentId);
  if (s.length <= 4) return '****';
  return '****' + s.slice(-4);
}

/** 将账号行映射为安全 DTO（不含原始学号/手机号，学号仅脱敏展示）。 */
function toAccountDto(row) {
  let masked = '';
  try {
    masked = maskStudentId(decryptField(row.student_id_enc));
  } catch {
    masked = '****';
  }
  return {
    id: Number(row.id),
    name: row.name,
    role: row.role,
    dept: row.dept ?? null,
    campus: row.campus ?? null,
    creditScore: Number(row.credit_score),
    studentIdMasked: masked,
    createdAt: Number(row.created_at),
  };
}

/**
 * 使用学号与校园统一身份认证注册/登录（FR-01）。
 * 同一学号只能绑定一次（student_id_hash 唯一约束）；已存在则直接登录并签发新会话。
 * @returns {{ account, token, refreshToken, expiresAt, isNew }}
 */
export function loginByStudentId(db, { studentId, name, dept, campus, phone, role = ROLES.STUDENT }) {
  if (typeof studentId !== 'string' || studentId.trim() === '') {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '学号不能为空');
  }
  const sidHash = hashField(studentId);
  const existing = db.prepare('SELECT * FROM accounts WHERE student_id_hash = ?').get(sidHash);

  let account;
  if (existing) {
    account = existing;
  } else {
    const enc = encryptField(studentId);
    const phoneEnc = phone ? encryptField(phone) : null;
    const now = Date.now();
    const info = db.prepare(
      `INSERT INTO accounts
         (student_id_hash, student_id_enc, name, phone_enc, role, dept, campus, credit_score, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 100, ?)`
    ).run(sidHash, enc, name, phoneEnc, role, dept ?? null, campus ?? null, now);
    account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(info.lastInsertRowid));
  }

  const { token, refreshToken, expiresAt } = issueSession(db, Number(account.id));
  return {
    account: toAccountDto(account),
    token,
    refreshToken,
    expiresAt,
    isNew: !existing,
  };
}

/** 为账号签发带签名的可刷新会话令牌，并持久化令牌哈希（支持撤销与重启校验）。 */
function issueSession(db, accountId, ttlMs = SESSION_TTL_MS) {
  const payload = { sub: accountId, iat: Date.now() };
  const token = signToken(payload, ttlMs);
  const refreshToken = randomToken(24);
  const now = Date.now();
  const expiresAt = now + ttlMs;
  db.prepare(
    `INSERT INTO sessions (token_hash, account_id, refresh_token_hash, expires_at, revoked, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  ).run(hashField(token), accountId, hashField(refreshToken), expiresAt, now);
  return { token, refreshToken, expiresAt };
}

/** 刷新会话：校验刷新令牌并签发新会话令牌。 */
export function refreshSession(db, refreshToken) {
  if (typeof refreshToken !== 'string') {
    throw new DomainError(ErrorCode.INVALID_SESSION_TOKEN);
  }
  const rh = hashField(refreshToken);
  const row = db.prepare(
    'SELECT * FROM sessions WHERE refresh_token_hash = ? AND revoked = 0'
  ).get(rh);
  if (!row) throw new DomainError(ErrorCode.INVALID_SESSION_TOKEN);
  if (Number(row.expires_at) < Date.now()) {
    db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(row.id);
    throw new DomainError(ErrorCode.SESSION_EXPIRED);
  }
  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(row.id);
  const { token, refreshToken: rt, expiresAt } = issueSession(db, Number(row.account_id));
  return { token, refreshToken: rt, expiresAt };
}

/** 依据令牌解析账号；令牌签名/过期/撤销任一不满足即返回 null。 */
export function getAccountByToken(db, token) {
  const body = verifyToken(token);
  if (!body) return null;
  const th = hashField(token);
  const session = db.prepare(
    'SELECT * FROM sessions WHERE token_hash = ? AND revoked = 0'
  ).get(th);
  if (!session) return null;
  if (Number(session.expires_at) < Date.now()) return null;
  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(session.account_id);
  if (!account) return null;
  return toAccountDto(account);
}

/** 撤销会话令牌（登出）。 */
export function revokeSession(db, token) {
  if (typeof token !== 'string') return false;
  const info = db.prepare(
    'UPDATE sessions SET revoked = 1 WHERE token_hash = ? AND revoked = 0'
  ).run(hashField(token));
  return Number(info.changes) > 0;
}

/** 依据账号 id 取账号（内部使用，含加密学号，禁止直接暴露给接口）。 */
export function getAccountById(db, accountId) {
  return db.prepare('SELECT * FROM accounts WHERE id = ?').get(accountId);
}

/** 安全 DTO 包装账号行。 */
export function toAccountPublic(db, accountId) {
  const row = getAccountById(db, accountId);
  return row ? toAccountDto(row) : null;
}

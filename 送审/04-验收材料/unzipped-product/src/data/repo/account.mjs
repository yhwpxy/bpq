// src/data/repo/account.mjs
// 账号与会话持久化仓储（FR-01 / NFR-04 / NFR-07）。
// 学号、手机号加密存储（NFR-04）；学号哈希用于唯一约束与等值查找。
// 会话采用「带签名无状态令牌 + 持久化会话行」双保险：重启后可校验与撤销。

import { hashField, encryptField, decryptField, signToken, verifyToken } from '../../shared/crypto.mjs';
import { SESSION_TTL_MS, ROLES } from '../../shared/constants.mjs';
import { withTx } from './tx.mjs';
import { DomainError, ErrorCode } from '../../shared/error-code.mjs';
import { structuredLog } from '../../shared/audit.mjs';

/** 隐藏敏感字段，接口响应不得原样返回（NFR-04）。 */
function sanitizeAccount(row) {
  if (!row) return null;
  return {
    id: row.id,
    studentIdMasked: maskStudentId(row.student_id_enc),
    name: row.name,
    role: row.role,
    dept: row.dept ?? null,
    campus: row.campus ?? null,
    creditScore: row.credit_score,
    createdAt: row.created_at,
  };
}

/** 学号脱敏展示：只保留末 4 位，前缀打码（NFR-04）。 */
function maskStudentId(enc) {
  let plain;
  try {
    plain = decryptField(enc);
  } catch {
    return '****';
  }
  if (plain.length <= 4) return '****';
  return '****' + plain.slice(-4);
}

/**
 * 学号登录/注册（校园统一身份认证，不新建密码体系）。
 * 禁止重复绑定同一学号：同一学号哈希命中即复用既有账号。
 * 返回 { account, token }，account 为脱敏视图。
 */
export function loginByStudentId(db, { studentId, name, dept, campus, phone } = {}) {
  if (typeof studentId !== 'string' || !studentId.trim()) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'studentId 不能为空');
  }
  if (typeof name !== 'string' || !name.trim()) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'name 不能为空');
  }
  const sidHash = hashField(studentId);

  return withTx(db, (tx) => {
    let account = tx
      .prepare('SELECT * FROM accounts WHERE student_id_hash = ?')
      .get(sidHash);

    if (!account) {
      // 原子绑定：依赖 UNIQUE(student_id_hash) 防止并发重复绑定。
      const info = tx
        .prepare(
          `INSERT INTO accounts
             (student_id_hash, student_id_enc, name, phone_enc, role, dept, campus, credit_score, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          sidHash,
          encryptField(studentId),
          name.trim(),
          phone != null ? encryptField(String(phone)) : null,
          ROLES.STUDENT,
          dept ?? null,
          campus ?? null,
          100,
          Date.now()
        );
      account = tx.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(info.lastInsertRowid));
    }

    const token = issueSession(tx, account.id, account.role);
    structuredLog({ level: 'info', event: 'auth.login', data: { accountId: account.id, role: account.role } });
    return { account: sanitizeAccount(account), token };
  });
}

/** 签发会话令牌并持久化会话行（可撤销、可刷新）。 */
function issueSession(db, accountId, role) {
  const token = signToken({ sub: accountId, role }, SESSION_TTL_MS);
  const tokenHash = hashField(token);
  const now = Date.now();
  db.prepare(
    `INSERT INTO sessions (token_hash, account_id, refresh_token_hash, expires_at, revoked, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`
  ).run(tokenHash, accountId, null, now + SESSION_TTL_MS, now);
  return token;
}

/** 刷新会话令牌：旧令牌撤销，签发新令牌（FR-01 可刷新）。 */
export function refreshSession(db, token) {
  const payload = verifyToken(token);
  if (!payload) return null;
  const tokenHash = hashField(token);
  const existing = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash);
  if (!existing || existing.revoked === 1 || existing.expires_at < Date.now()) return null;
  return withTx(db, (tx) => {
    tx.prepare('UPDATE sessions SET revoked = 1 WHERE token_hash = ?').run(tokenHash);
    const acct = tx.prepare('SELECT * FROM accounts WHERE id = ?').get(payload.sub);
    if (!acct) return null;
    const newToken = issueSession(tx, acct.id, acct.role);
    return { account: sanitizeAccount(acct), token: newToken };
  });
}

/** 校验令牌并返回账号（脱敏视图）；无效/过期/已撤销返回 null。 */
export function getAccountByToken(db, token) {
  if (typeof token !== 'string' || !token) return null;
  const payload = verifyToken(token);
  if (!payload) return null;
  const tokenHash = hashField(token);
  const session = db
    .prepare('SELECT * FROM sessions WHERE token_hash = ?')
    .get(tokenHash);
  if (!session || session.revoked === 1 || session.expires_at < Date.now()) return null;
  const acct = db.prepare('SELECT * FROM accounts WHERE id = ?').get(payload.sub);
  return sanitizeAccount(acct);
}

/** 撤销会话（登出）。 */
export function revokeSession(db, token) {
  const tokenHash = hashField(token);
  const info = db.prepare('UPDATE sessions SET revoked = 1 WHERE token_hash = ?').run(tokenHash);
  return info.changes > 0;
}

/** 按 ID 取账号（脱敏视图）。 */
export function getAccountById(db, id) {
  return sanitizeAccount(db.prepare('SELECT * FROM accounts WHERE id = ?').get(id));
}

/** 按学号取账号（脱敏视图），供审计/运营查询。 */
export function findAccountByStudentId(db, studentId) {
  const sidHash = hashField(studentId);
  return sanitizeAccount(db.prepare('SELECT * FROM accounts WHERE student_id_hash = ?').get(sidHash));
}

/** 更新信用分（FR-09 评价影响信用分），返回新分。 */
export function updateCreditScore(db, accountId, delta) {
  if (!Number.isInteger(delta)) throw new DomainError(ErrorCode.INVALID_ARGUMENT, '信用分增量必须为整数');
  return withTx(db, (tx) => {
    const acct = tx.prepare('SELECT credit_score FROM accounts WHERE id = ?').get(accountId);
    if (!acct) throw new DomainError(ErrorCode.NOT_FOUND, '账号不存在');
    const next = Math.max(0, acct.credit_score + delta);
    tx.prepare('UPDATE accounts SET credit_score = ? WHERE id = ?').run(next, accountId);
    return next;
  });
}

/**
 * users 仓储（FR-01 / NFR-04 / NFR-07）：学号/手机号只落密文（v1: 前缀）、确定性 HMAC 哈希与掩码。
 * 明文绝不写入数据库；登录查找使用 `student_id_hash` 唯一索引。
 */
import { AppError, CREDIT, ERROR_CODES, newId, nowIso, validatePhone } from '../shared/index.mjs';
import { createPiiCipher } from './crypto.mjs';
import { isConstraintError } from './tx.mjs';
import { all, get, run } from './sql.mjs';
import { userRowToPublic } from './mappers.mjs';

function asCipher(cipherOrKey) {
  if (cipherOrKey && typeof cipherOrKey.encryptStudentId === 'function') return cipherOrKey;
  return createPiiCipher(cipherOrKey);
}

export function toPublic(row) {
  return userRowToPublic(row);
}

export function findById(db, id) {
  return get(db, 'SELECT * FROM users WHERE id = ?', id);
}

export function findByStudentHash(db, studentIdHash) {
  return get(db, 'SELECT * FROM users WHERE student_id_hash = ?', studentIdHash);
}

export function findByStudentId(db, cipherOrKey, studentId) {
  const cipher = asCipher(cipherOrKey);
  return findByStudentHash(db, cipher.hashStudentId(studentId));
}

export function findByPhoneHash(db, phoneHash) {
  return get(db, 'SELECT * FROM users WHERE phone_hash = ?', phoneHash);
}

export function listUsers(db, { role } = {}) {
  if (role) return all(db, 'SELECT * FROM users WHERE role = ? ORDER BY created_at ASC, id ASC', role);
  return all(db, 'SELECT * FROM users ORDER BY created_at ASC, id ASC');
}

/** 读取并解密学号（仅服务端内部使用，绝不直接放进响应/日志）。 */
export function decryptStudentId(row, cipherOrKey) {
  if (!row?.student_id_enc) return null;
  return asCipher(cipherOrKey).decryptStudentId(row.student_id_enc);
}

/** 读取并解密手机号（仅服务端内部使用）。 */
export function decryptPhone(row, cipherOrKey) {
  if (!row?.phone_enc) return null;
  return asCipher(cipherOrKey).decryptPhone(row.phone_enc);
}

/**
 * 新建账号（校园统一身份认证沙箱首次登录即注册）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object | string} cipherOrKey createPiiCipher 结果或 PII_ENCRYPTION_KEY
 * @param {{ id?: string, studentId?: string, student_id?: string, name: string, phone?: string | null,
 *   role?: 'student' | 'admin', creditScore?: number, now?: string }} input
 */
export function createUser(db, cipherOrKey, input = {}) {
  const cipher = asCipher(cipherOrKey);
  const studentId = String(input.studentId ?? input.student_id ?? '').trim();
  if (!studentId) throw new TypeError('createUser 需要 studentId');
  const name = String(input.name ?? '').trim();
  if (!name) throw new TypeError('createUser 需要 name');
  const role = input.role === 'admin' ? 'admin' : 'student';
  const phoneRaw = input.phone ?? input.phoneNumber ?? null;
  const phone = phoneRaw === null || phoneRaw === undefined || phoneRaw === '' ? null : validatePhone(phoneRaw);
  const now = input.now ?? nowIso();
  const id = input.id ?? newId('usr');
  const creditScore = Number.isInteger(input.creditScore) ? input.creditScore : CREDIT.INITIAL_SCORE;

  const studentIdHash = cipher.hashStudentId(studentId);
  if (findByStudentHash(db, studentIdHash)) {
    throw new AppError(ERROR_CODES.AUTH_STUDENT_ALREADY_BOUND, '该学号已绑定账号', { details: { field: 'studentId' } });
  }
  try {
    run(
      db,
      `INSERT INTO users (id, student_id_enc, student_id_hash, student_id_masked, name,
         phone_enc, phone_hash, phone_masked, role, credit_score, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      cipher.encryptStudentId(studentId),
      studentIdHash,
      cipher.maskStudentId(studentId),
      name,
      phone ? cipher.encryptPhone(phone) : null,
      phone ? cipher.hashPhone(phone) : null,
      phone ? cipher.maskPhone(phone) : null,
      role,
      creditScore,
      now,
      now,
    );
  } catch (error) {
    if (isConstraintError(error) && /student_id_hash/.test(String(error.message))) {
      throw new AppError(ERROR_CODES.AUTH_STUDENT_ALREADY_BOUND, '该学号已绑定账号', { details: { field: 'studentId' } });
    }
    throw error;
  }
  return findById(db, id);
}

/** 更新姓名（校园统一身份认证资料变更时使用）。 */
export function updateName(db, id, name, now = nowIso()) {
  run(db, 'UPDATE users SET name = ?, updated_at = ? WHERE id = ?', String(name).trim(), now, id);
  return findById(db, id);
}

/** 更新或清除手机号（重新加密 + 哈希 + 掩码）。 */
export function updatePhone(db, id, cipherOrKey, phone, now = nowIso()) {
  const cipher = asCipher(cipherOrKey);
  const normalized = phone === null || phone === undefined || phone === '' ? null : validatePhone(phone);
  run(
    db,
    'UPDATE users SET phone_enc = ?, phone_hash = ?, phone_masked = ?, updated_at = ? WHERE id = ?',
    normalized ? cipher.encryptPhone(normalized) : null,
    normalized ? cipher.hashPhone(normalized) : null,
    normalized ? cipher.maskPhone(normalized) : null,
    now,
    id,
  );
  return findById(db, id);
}

export function updateRole(db, id, role, now = nowIso()) {
  run(db, 'UPDATE users SET role = ?, updated_at = ? WHERE id = ?', role === 'admin' ? 'admin' : 'student', now, id);
  return findById(db, id);
}

/** 信用分增量更新（夹在 0..150），返回最新信用分。 */
export function adjustCreditScore(db, id, delta, now = nowIso()) {
  const row = findById(db, id);
  if (!row) throw new AppError(ERROR_CODES.NOT_FOUND, '用户不存在', { details: { userId: id } });
  const step = Number(delta);
  if (!Number.isSafeInteger(step)) throw new TypeError('credit delta 必须为整数');
  const next = Math.min(CREDIT.MAX_SCORE, Math.max(CREDIT.MIN_SCORE, Number(row.credit_score) + step));
  run(db, 'UPDATE users SET credit_score = ?, updated_at = ? WHERE id = ?', next, now, id);
  return next;
}

export const users = Object.freeze({
  toPublic, findById, findByStudentHash, findByStudentId, findByPhoneHash, listUsers,
  decryptStudentId, decryptPhone, createUser, updateName, updatePhone, updateRole, adjustCreditScore,
});

export default users;

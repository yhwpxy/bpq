// src/security/p2-t11-impl.mjs
// P2.T11 — 权限与审计模块（[security] 切片）
// 覆盖需求：FR-13（按角色鉴权 + 越权 403 + 审计）、FR-14（只追加审计日志）、NFR-04（敏感字段加密存储与脱敏）。
//
// 领域术语（统一术语表）：
// - EnrollmentTicket：登录尝试凭证（鉴权上下文来源）。
// - JournalEntry：审计日志条目——不可变、只追加，严格记录操作人、对象、前后状态与时间。
// - ReworkLoop：有界返工——审计写入失败即抛错由调用方回滚，不做无限重试。
// - TwinGraph：规格与可执行图同步——verifyContract() 提供运行时自检。
//
// 复用上游共享契约（不重复实现）：
//   - src/shared/constants.mjs  ROLES / ERROR_CODES
//   - src/shared/crypto.mjs     encryptField / decryptField / hashField（NFR-04 加密）
//   - src/shared/audit.mjs      appendAudit（FR-14 追加审计，insert 侧复用）
//   - src/shared/errors.mjs     AppError / forbidden

import { ROLES, ERROR_CODES } from '../shared/constants.mjs';
import { encryptField, decryptField, hashField } from '../shared/crypto.mjs';
import { appendAudit } from '../shared/audit.mjs';
import { AppError, forbidden } from '../shared/errors.mjs';

// ---------------------------------------------------------------------------
// FR-13 角色策略：学生不得访问运营接口。
// ---------------------------------------------------------------------------
const ADMIN_ONLY_PREFIXES = Object.freeze(['/admin', '/ops']);

/** 敏感字段集合：接口响应一律脱敏，禁止原样返回（NFR-04）。 */
export const SENSITIVE_FIELDS = Object.freeze(['studentId', 'student_id', 'phone', 'mobile', 'idNumber']);

/**
 * 角色鉴权决策：返回布尔（true=允许，false=越权）。
 * @param {string} role
 * @param {string} [path]
 */
export function authorizeRole(role, path = '') {
  if (role === ROLES.ADMIN) return true;
  if (role !== ROLES.STUDENT) return false;
  const p = String(path || '');
  return !ADMIN_ONLY_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

/**
 * 资源鉴权门禁（供服务层直接调用）。
 * 未登录抛 401；学生访问运营资源抛 403 并写入审计日志（FR-13）。
 * @param {object} db node:sqlite DatabaseSync
 * @param {object|null} user { id, role }
 * @param {'admin'|'student'} resource 所需角色域
 * @param {object} [opts] { objectType, objectId, orderNo, action }
 * @returns {object} user
 */
export function authorize(db, user, resource, opts = {}) {
  if (!user) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 'unauthenticated');
  }
  const requiredRole = resource === 'admin' ? ROLES.ADMIN : ROLES.STUDENT;
  if (requiredRole === ROLES.ADMIN && user.role !== ROLES.ADMIN) {
    appendAuditLog(db, {
      actorId: user.id ?? null,
      objectType: opts.objectType ?? resource,
      objectId: opts.objectId != null ? String(opts.objectId) : null,
      orderNo: opts.orderNo ?? null,
      beforeState: JSON.stringify({ role: user.role, action: opts.action ?? null }),
      afterState: JSON.stringify({ denied: true, status: 403 }),
      reason: 'forbidden',
    });
    throw forbidden('forbidden');
  }
  return user;
}

/**
 * HTTP 角色守卫中间件。
 * @param {string|string[]} roles
 * @param {object} opts { getSession(req), db }
 */
export function requireRole(roles, opts) {
  const allowed = Array.isArray(roles) ? roles : [roles];
  return async function guard(req, res, next) {
    const session = opts?.getSession ? await opts.getSession(req) : (req?.session ?? null);
    const role = session?.role ?? null;
    if (!role) {
      res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, code: ERROR_CODES.UNAUTHORIZED, error: 'unauthenticated' }));
      return;
    }
    if (!allowed.includes(role) || !authorizeRole(role, req?.url)) {
      if (opts?.db) {
        try {
          appendAuditLog(opts.db, {
            actorId: session.accountId ?? session.id ?? null,
            objectType: 'access',
            objectId: String(req?.url ?? ''),
            beforeState: JSON.stringify({ role, allowed: allowed.join(',') }),
            afterState: JSON.stringify({ denied: true, status: 403 }),
            reason: 'forbidden',
          });
        } catch {
          /* 审计失败不阻断 403（ReworkLoop 语义：由调用方决定补偿） */
        }
      }
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, code: ERROR_CODES.FORBIDDEN, error: 'forbidden' }));
      return;
    }
    req.securityContext = { role, accountId: session.accountId ?? session.id ?? null };
    await next();
  };
}

// ---------------------------------------------------------------------------
// FR-14 审计：只追加，可按订单号检索。
// ---------------------------------------------------------------------------

/** 追加一条审计记录（JournalEntry 语义，insert 复用 shared/audit.appendAudit）。 */
export function appendAuditLog(db, entry) {
  return appendAudit(db, entry);
}

/** 按订单号检索审计记录（FR-14，返回完整列含 order_no）。 */
export function queryAuditByOrder(db, orderNo) {
  return db
    .prepare(
      `SELECT id, actor_id, object_type, object_id, order_no, before_state, after_state, reason, created_at
       FROM audit_logs WHERE order_no = ? ORDER BY id ASC`
    )
    .all(String(orderNo));
}

/**
 * 安装只追加触发器：禁止 UPDATE/DELETE audit_logs（FR-14）。
 * @param {object} db node:sqlite DatabaseSync
 */
export function installAuditTriggers(db) {
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'append-only: audit_logs is immutable');
    END;`);
  db.exec(`CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'append-only: audit_logs is immutable');
    END;`);
}

// ---------------------------------------------------------------------------
// NFR-04 敏感字段：加密存储 + 响应脱敏。
// ---------------------------------------------------------------------------

/** 加密存储（复用 shared/crypto.encryptField，AES-256-GCM）。 */
export function encryptSensitive(plain) {
  return encryptField(plain);
}

/** 解密（内部使用，响应前不得直接返回明文）。 */
export function decryptSensitive(token) {
  return decryptField(token);
}

/** 不可逆哈希，用于唯一性约束与等值查找。 */
export function hashSensitive(value) {
  return hashField(value);
}

/**
 * 账户敏感字段加密封装：返回 { studentIdEnc, studentIdHash, phoneEnc, ...rest }。
 * @param {object} account { studentId, phone, ...rest }
 */
export function encryptSensitiveAccount(account) {
  const { studentId, phone, ...rest } = account ?? {};
  return {
    ...rest,
    studentIdEnc: studentId != null ? encryptField(studentId) : null,
    studentIdHash: studentId != null ? hashField(studentId) : null,
    phoneEnc: phone != null ? encryptField(phone) : null,
  };
}

/** 脱敏（按类型）。 */
export function maskSensitive(value, kind = '') {
  if (value == null) return value;
  const s = String(value);
  if (kind === 'phone' || kind === 'mobile') {
    if (s.length < 7) return '*'.repeat(s.length);
    return `${s.slice(0, 3)}****${s.slice(-4)}`;
  }
  if (kind === 'idNumber') {
    if (s.length <= 8) return '*'.repeat(s.length);
    return `${s.slice(0, 4)}**********${s.slice(-4)}`;
  }
  // 学号默认：保留前 3 后 3
  if (s.length <= 6) return '*'.repeat(s.length);
  return `${s.slice(0, 3)}****${s.slice(-3)}`;
}

/** 学号脱敏。 */
export function maskStudentId(value) {
  return maskSensitive(value, 'studentId');
}

/** 手机号脱敏。 */
export function maskPhone(value) {
  return maskSensitive(value, 'phone');
}

/**
 * 递归脱敏对象中的敏感字段（返回新对象，不改入参）。
 * @param {*} obj
 * @param {string[]} [fields]
 */
export function redactSensitive(obj, fields = SENSITIVE_FIELDS) {
  if (obj == null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map((v) => redactSensitive(v, fields));
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (fields.includes(k)) out[k] = maskSensitive(v, k);
    else if (v && typeof v === 'object') out[k] = redactSensitive(v, fields);
    else out[k] = v;
  }
  return out;
}

/** 账户对象脱敏（响应用，不返回明文学号/手机号）。 */
export function redactAccount(account) {
  return redactSensitive(account);
}

// ---------------------------------------------------------------------------
// TwinGraph 运行时自检
// ---------------------------------------------------------------------------
export function verifyContract() {
  const checks = [
    ['authorize student->admin denied', authorizeRole('student', '/admin/products') === false],
    ['authorize admin->admin ok', authorizeRole('admin', '/admin/products') === true],
    ['authorize student->products ok', authorizeRole('student', '/products') === true],
    ['mask phone', maskPhone('13812345678') === '138****5678'],
    ['mask studentId', maskStudentId('2024001234') === '202****234'],
    ['encrypt/decrypt roundtrip', (() => {
      const enc = encryptSensitive('2024001234');
      return enc !== '2024001234' && decryptSensitive(enc) === '2024001234';
    })()],
    ['roles value', ROLES.ADMIN === 'admin' && ROLES.STUDENT === 'student'],
  ];
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  return failed.length === 0 ? true : failed;
}

export default {
  ROLES,
  ERROR_CODES,
  SENSITIVE_FIELDS,
  authorizeRole,
  authorize,
  requireRole,
  appendAuditLog,
  queryAuditByOrder,
  installAuditTriggers,
  encryptSensitive,
  decryptSensitive,
  hashSensitive,
  encryptSensitiveAccount,
  maskSensitive,
  maskStudentId,
  maskPhone,
  redactSensitive,
  redactAccount,
  verifyContract,
};

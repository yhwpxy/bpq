// src/auth/p2-t1-impl.mjs
// P2.T1 — 账号与校园身份认证模块 (FR-01, NFR-07, NFR-04)
//
// 职责：学生通过学号 + 校园统一身份认证完成注册/登录，签发可刷新会话令牌。
//   - 会话状态持久化到 SQLite（复用共享 schema 的 accounts / sessions 表），
//     服务重启后仍可校验与撤销；禁止重复绑定同一学号（student_id_hash UNIQUE）。
//   - 敏感字段（学号、手机号）使用共享 crypto 加密存储，接口响应仅返回脱敏值。
//   - 刷新令牌独立持久化并支持轮换撤销。
//
// 术语：会话令牌签发遵循 [AcademicScheduling] EnrollmentTicket 的原子名额锁定思想，
// 即一次认证尝试幂等产生一条可撤销的会话记录，不使用进程内 Map。

import crypto from 'node:crypto';
import { openDb, migrate, withTransaction } from '../shared/db.mjs';
import { encryptField, decryptField, hashField, randomToken } from '../shared/crypto.mjs';
import { ErrorCode, DomainError } from '../shared/error-code.mjs';
import { ROLES, SESSION_TTL_MS } from '../shared/constants.mjs';

const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 刷新令牌有效期 30 天
const TOKEN_BYTES = 32;

function nowMs() {
  return Date.now();
}

// 令牌的不可逆摘要（令牌本身为高熵随机串，SHA-256 足够用于落库查找）。
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// ---- 敏感字段脱敏（接口响应不得原样返回学号/手机号原文） ----
export function maskStudentId(studentId) {
  const s = String(studentId || '');
  if (s.length <= 4) return '*'.repeat(s.length);
  return s.slice(0, 2) + '*'.repeat(s.length - 4) + s.slice(-2);
}

export function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length < 7) return '*'.repeat(s.length);
  return s.slice(0, 3) + '****' + s.slice(-4);
}

export class AuthService {
  /**
   * @param {{db?: import('node:sqlite').DatabaseSync, dbPath?: string}} opts
   *   - db: 复用外部数据库连接（例如 web 服务层持有），构造时会补跑共享幂等迁移。
   *   - dbPath: 使用该路径打开并执行共享幂等迁移。
   * 两者均缺省时使用 process.env.DB_PATH。
   */
  constructor({ db, dbPath } = {}) {
    if (db) {
      this.db = db;
      this.ownsDb = false;
    } else {
      this.db = openDb(dbPath || process.env.DB_PATH);
      this.ownsDb = true;
    }
    this._migrate();
  }

  _migrate() {
    // 确保共享 schema（accounts / sessions 等）已就绪（幂等，可安全重复调用）。
    migrate(this.db);
    // 刷新令牌独立持久化，支撑轮换撤销与跨重启校验。
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS auth_refresh_tokens (
        token_hash TEXT PRIMARY KEY,
        session_id INTEGER NOT NULL,
        account_id INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_auth_refresh_account ON auth_refresh_tokens(account_id);
      CREATE INDEX IF NOT EXISTS idx_auth_refresh_session ON auth_refresh_tokens(session_id);
    `);
  }

  close() {
    if (this.ownsDb) this.db.close();
  }

  // 注册（首次校园身份认证）：学号未绑定时创建账号并签发会话。
  // 同一学号重复注册抛 STUDENT_ID_ALREADY_BOUND（禁止重复绑定）。
  register({ studentId, name, phone, dept, campus } = {}) {
    if (!studentId || !name) {
      throw new DomainError(ErrorCode.INVALID_ARGUMENT, '学号与姓名为必填');
    }
    const sidHash = hashField(studentId);
    const existing = this.db.prepare('SELECT id FROM accounts WHERE student_id_hash = ?').get(sidHash);
    if (existing) {
      throw new DomainError(ErrorCode.STUDENT_ID_ALREADY_BOUND, '该学号已绑定校园账号，禁止重复绑定');
    }
    const encSid = encryptField(studentId);
    const encPhone = encryptField(phone || '');
    const accountId = withTransaction(this.db, (db) => {
      const info = db.prepare(
        `INSERT INTO accounts
           (student_id_hash, student_id_enc, name, phone_enc, role, dept, campus, credit_score, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 100, ?)`
      ).run(sidHash, encSid, name, encPhone, ROLES.STUDENT, dept || '', campus || '', nowMs());
      return Number(info.lastInsertRowid);
    });
    const user = this._getUser(accountId);
    return this._issueSession(user);
  }

  // 校园统一身份认证回调：幂等处理「首次注册」与「已注册登录」。
  // 已绑定学号时直接签发新会话，未绑定时走注册流程。
  campusAuthCallback({ studentId, name, phone, dept, campus, campusToken } = {}) {
    if (!studentId || !name) {
      throw new DomainError(ErrorCode.INVALID_ARGUMENT, '学号与姓名为必填');
    }
    const sidHash = hashField(studentId);
    const existing = this.db.prepare('SELECT id FROM accounts WHERE student_id_hash = ?').get(sidHash);
    if (existing) {
      return this.login({ studentId, name });
    }
    // campusToken 由上游统一身份认证网关核验，此处仅透传注册。
    return this.register({ studentId, name, phone, dept, campus });
  }

  // 登录：学号已绑定时校验身份并签发可刷新会话令牌。
  login({ studentId, name } = {}) {
    if (!studentId) {
      throw new DomainError(ErrorCode.INVALID_ARGUMENT, '学号为必填');
    }
    const sidHash = hashField(studentId);
    const row = this.db.prepare('SELECT id, name FROM accounts WHERE student_id_hash = ?').get(sidHash);
    if (!row) {
      throw new DomainError(ErrorCode.UNAUTHORIZED, '学号未注册，请先完成校园身份认证');
    }
    if (name && row.name !== name) {
      throw new DomainError(ErrorCode.UNAUTHORIZED, '姓名与校园身份不符');
    }
    const user = this._getUser(row.id);
    return this._issueSession(user);
  }

  // 契约别名（对齐 DOMAIN_INTERFACES.AUTH_LOGIN）：loginByStudentId 等价 login。
  loginByStudentId(opts) {
    return this.login(opts);
  }

  // 校验访问令牌，返回脱敏后的用户信息；无效/过期/撤销返回 null。
  verify(accessToken) {
    if (!accessToken) return null;
    const hash = hashToken(accessToken);
    const row = this.db.prepare(
      `SELECT s.account_id, s.expires_at, s.revoked,
              a.name, a.student_id_enc, a.phone_enc, a.role
       FROM sessions s JOIN accounts a ON a.id = s.account_id
       WHERE s.token_hash = ?`
    ).get(hash);
    if (!row || row.revoked || row.expires_at < nowMs()) return null;
    return {
      userId: Number(row.account_id),
      name: row.name,
      studentId: maskStudentId(decryptField(row.student_id_enc)),
      phone: maskPhone(decryptField(row.phone_enc)),
      role: row.role,
    };
  }

  // 契约别名（对齐 DOMAIN_INTERFACES.AUTH_GET）：getAccountByToken 等价 verify。
  getAccountByToken(accessToken) {
    return this.verify(accessToken);
  }

  // 刷新会话：用刷新令牌轮换签发新会话，旧会话与旧刷新令牌随即撤销。
  refresh(refreshToken) {
    if (!refreshToken) {
      throw new DomainError(ErrorCode.INVALID_SESSION_TOKEN, '缺少刷新令牌');
    }
    const refreshHash = hashToken(refreshToken);
    const row = this.db.prepare(
      'SELECT session_id, account_id, expires_at, revoked FROM auth_refresh_tokens WHERE token_hash = ?'
    ).get(refreshHash);
    if (!row || row.revoked) {
      throw new DomainError(ErrorCode.INVALID_SESSION_TOKEN, '刷新令牌无效或已撤销');
    }
    if (row.expires_at < nowMs()) {
      throw new DomainError(ErrorCode.SESSION_EXPIRED, '刷新令牌已过期');
    }
    const user = this._getUser(row.account_id);
    withTransaction(this.db, (db) => {
      db.prepare('UPDATE auth_refresh_tokens SET revoked = 1 WHERE token_hash = ?').run(refreshHash);
      db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(row.session_id);
    });
    return this._issueSession(user);
  }

  // 撤销会话（登出）：令牌立即失效并持久化。
  revoke(accessToken) {
    if (!accessToken) return false;
    const hash = hashToken(accessToken);
    const sess = this.db.prepare('SELECT id, refresh_token_hash FROM sessions WHERE token_hash = ?').get(hash);
    const info = this.db.prepare('UPDATE sessions SET revoked = 1 WHERE token_hash = ? AND revoked = 0').run(hash);
    if (sess && sess.refresh_token_hash) {
      this.db.prepare('UPDATE auth_refresh_tokens SET revoked = 1 WHERE token_hash = ?').run(sess.refresh_token_hash);
    }
    return info.changes > 0;
  }

  // 检查学号是否已被绑定（重复绑定防护）。
  isStudentIdBound(studentId) {
    if (!studentId) return false;
    return !!this.db.prepare('SELECT 1 FROM accounts WHERE student_id_hash = ?').get(hashField(studentId));
  }

  _issueSession(user) {
    const accessToken = randomToken(TOKEN_BYTES);
    const refreshToken = randomToken(TOKEN_BYTES);
    const accessHash = hashToken(accessToken);
    const refreshHash = hashToken(refreshToken);
    const now = nowMs();
    const accessExpires = now + SESSION_TTL_MS;
    const refreshExpires = now + REFRESH_TTL_MS;
    withTransaction(this.db, (db) => {
      const info = db.prepare(
        `INSERT INTO sessions (token_hash, account_id, refresh_token_hash, expires_at, revoked, created_at)
         VALUES (?, ?, ?, ?, 0, ?)`
      ).run(accessHash, user.id, refreshHash, accessExpires, now);
      db.prepare(
        `INSERT INTO auth_refresh_tokens (token_hash, session_id, account_id, expires_at, revoked)
         VALUES (?, ?, ?, ?, 0)`
      ).run(refreshHash, Number(info.lastInsertRowid), user.id, refreshExpires);
    });
    return {
      accessToken,
      refreshToken,
      expiresAt: new Date(accessExpires).toISOString(),
      user,
    };
  }

  _getUser(accountId) {
    const row = this.db.prepare(
      'SELECT id, name, student_id_enc, phone_enc, role FROM accounts WHERE id = ?'
    ).get(accountId);
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, '账号不存在');
    return {
      id: Number(row.id),
      name: row.name,
      studentId: maskStudentId(decryptField(row.student_id_enc)),
      phone: maskPhone(decryptField(row.phone_enc)),
      role: row.role,
    };
  }
}

export default AuthService;

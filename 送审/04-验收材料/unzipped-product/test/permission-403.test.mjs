// test/permission-403.test.mjs — AC-09 FR-13 越权访问返回 403 并记审计
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { ROLES, ERROR_CODES } from '../src/shared/constants.mjs';
import { authorize, authorizeRole } from '../src/security/p2-t11-impl.mjs';

const dir = mkdtempSync(join(tmpdir(), 'perm-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

const student = data.loginByStudentId({ studentId: 'P-STUDENT', name: '学生' }).account;
const admin = data.loginByStudentId({ studentId: 'P-ADMIN', name: '管理员', role: ROLES.ADMIN }).account;

test('FR-13 角色策略：学生不得访问运营路径', () => {
  assert.equal(authorizeRole(student.role, '/admin/products'), false);
  assert.equal(authorizeRole(student.role, '/ops/report'), false);
  assert.equal(authorizeRole(student.role, '/products'), true);
  assert.equal(authorizeRole(admin.role, '/admin/products'), true);
});

test('FR-13 学生访问运营接口返回 403', () => {
  assert.throws(
    () => authorize(db, { id: student.id, role: student.role }, 'admin', {
      objectType: 'admin.dashboard', action: 'getDashboard', objectId: 'dash',
    }),
    (e) => e.code === ERROR_CODES.FORBIDDEN && e.statusCode === 403,
  );
});

test('FR-13 越权访问记入审计日志', () => {
  const before = db.prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE actor_id = ?')
    .get(student.id).c;
  try {
    authorize(db, { id: student.id, role: student.role }, 'admin', {
      objectType: 'admin.report', action: 'export', objectId: 'report',
    });
  } catch { /* expected */ }
  const after = db.prepare('SELECT COUNT(*) AS c FROM audit_logs WHERE actor_id = ?')
    .get(student.id).c;
  assert.ok(after > before);
});

test('FR-13 管理员可访问运营接口', () => {
  assert.doesNotThrow(() =>
    authorize(db, { id: admin.id, role: admin.role }, 'admin', {
      objectType: 'admin.dashboard', action: 'getDashboard', objectId: 'dash',
    }));
});

test('FR-13 未登录返回 401（非 403）', () => {
  assert.throws(
    () => authorize(db, null, 'student', {}),
    (e) => e.code === ERROR_CODES.UNAUTHORIZED && e.statusCode === 401,
  );
});

test('FR-13 学生访问学生资源放行', () => {
  assert.doesNotThrow(() =>
    authorize(db, { id: student.id, role: student.role }, 'student', {}));
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

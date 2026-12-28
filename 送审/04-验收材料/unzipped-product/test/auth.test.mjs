// test/auth.test.mjs — AC-01 FR-01 学号绑定与令牌签发
// 真实导入 src/data/accounts.mjs + src/shared/db.mjs，使用真实 SQLite 文件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import * as accounts from '../src/data/accounts.mjs';

const dir = mkdtempSync(join(tmpdir(), 'auth-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);

test('FR-01 学号注册登录并签发会话令牌', () => {
  const r = accounts.loginByStudentId(db, { studentId: '20210001', name: '张三', dept: '计算机学院', campus: '主校区' });
  assert.equal(r.isNew, true);
  assert.ok(r.token && r.token.includes('.'));
  assert.ok(r.refreshToken);
  assert.ok(r.expiresAt > Date.now());
  // 学号脱敏，不得原样返回（NFR-04）
  assert.ok(!r.account.studentIdMasked.includes('20210001'));
  assert.equal(r.account.name, '张三');
});

test('FR-01 同一学号重复登录不重复绑定，返回同一账号', () => {
  const a = accounts.loginByStudentId(db, { studentId: '20210002', name: '李四' });
  const b = accounts.loginByStudentId(db, { studentId: '20210002', name: '李四改名' });
  assert.equal(a.isNew, true);
  assert.equal(b.isNew, false);
  assert.equal(a.account.id, b.account.id);
});

test('FR-01 会话令牌可通过持久化存储校验并撤销', () => {
  const r = accounts.loginByStudentId(db, { studentId: '20210003', name: '王五' });
  const acct = accounts.getAccountByToken(db, r.token);
  assert.ok(acct);
  assert.equal(acct.id, r.account.id);
  // 撤销后失效
  assert.equal(accounts.revokeSession(db, r.token), true);
  assert.equal(accounts.getAccountByToken(db, r.token), null);
});

test('FR-01 刷新令牌可签发新会话', () => {
  const r = accounts.loginByStudentId(db, { studentId: '20210004', name: '赵六' });
  const ref = accounts.refreshSession(db, r.refreshToken);
  assert.ok(ref.token && ref.token !== r.token);
  assert.ok(accounts.getAccountByToken(db, ref.token));
  // 旧令牌已撤销
  assert.equal(accounts.getAccountByToken(db, r.token), null);
});

test('FR-01 非法刷新令牌被拒绝', () => {
  assert.throws(() => accounts.refreshSession(db, 'bogus-token'), (e) => e.code === 2002);
});

test('FR-01 会话状态跨连接持久化（重启恢复）', () => {
  const r = accounts.loginByStudentId(db, { studentId: '20210005', name: '孙七' });
  // 用新连接验证会话可恢复（模拟重启）
  const db2 = openDb(dbPath);
  try {
    const acct2 = accounts.getAccountByToken(db2, r.token);
    assert.ok(acct2);
    assert.equal(acct2.id, r.account.id);
  } finally {
    db2.close();
  }
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

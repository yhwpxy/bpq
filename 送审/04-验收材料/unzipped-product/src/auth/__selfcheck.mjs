// src/auth/__selfcheck.mjs
// P2.T1 本地功能自检（非 *.test.*，供开发者 run_node mode=test 验证核心行为）。
// 验证：注册/登录签发令牌、重复学号拒绝、令牌校验/刷新/撤销、重启持久化、敏感字段脱敏。

import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuthService, maskStudentId, maskPhone } from './p2-t1-impl.mjs';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-'));
  return path.join(dir, 'test.db');
}

test('注册签发令牌，令牌可校验，敏感字段脱敏', () => {
  const dbPath = tmpDb();
  const svc = new AuthService({ dbPath });
  const res = svc.register({ studentId: '20240001', name: '张三', phone: '13800001111' });
  assert.ok(res.accessToken);
  assert.ok(res.refreshToken);
  assert.ok(res.user);
  assert.ok(res.user.studentId !== '20240001', '学号不得原样返回');
  assert.ok(res.user.phone !== '13800001111', '手机号不得原样返回');
  assert.ok(maskStudentId('20240001').includes('*'));
  assert.ok(maskPhone('13800001111').includes('****'));
  const verified = svc.verify(res.accessToken);
  assert.ok(verified);
  assert.strictEqual(verified.name, '张三');
  assert.strictEqual(verified.role, 'student');
  svc.close();
});

test('重复绑定同一学号被拒绝', () => {
  const dbPath = tmpDb();
  const svc = new AuthService({ dbPath });
  svc.register({ studentId: '20240002', name: '李四' });
  assert.throws(() => svc.register({ studentId: '20240002', name: '李四' }), (e) => {
    return e.code === 2001;
  });
  assert.strictEqual(svc.isStudentIdBound('20240002'), true);
  svc.close();
});

test('登录、刷新轮换与撤销', () => {
  const dbPath = tmpDb();
  const svc = new AuthService({ dbPath });
  svc.register({ studentId: '20240003', name: '王五' });
  const login = svc.login({ studentId: '20240003', name: '王五' });
  assert.ok(login.accessToken);
  const refreshed = svc.refresh(login.refreshToken);
  assert.ok(refreshed.accessToken);
  assert.ok(refreshed.accessToken !== login.accessToken, '刷新应轮换令牌');
  assert.strictEqual(svc.verify(login.accessToken), null, '旧会话应被撤销');
  assert.ok(svc.verify(refreshed.accessToken));
  // 旧刷新令牌不可复用
  assert.throws(() => svc.refresh(login.refreshToken));
  svc.revoke(refreshed.accessToken);
  assert.strictEqual(svc.verify(refreshed.accessToken), null);
  svc.close();
});

test('重启后会话仍可校验（SQLite 持久化）', () => {
  const dbPath = tmpDb();
  const a = new AuthService({ dbPath });
  const res = a.register({ studentId: '20240004', name: '赵六', phone: '13900002222' });
  a.close();
  const b = new AuthService({ dbPath });
  const verified = b.verify(res.accessToken);
  assert.ok(verified, '重启后令牌应仍可校验');
  assert.strictEqual(verified.name, '赵六');
  b.close();
});

test('校园统一身份认证回调幂等', () => {
  const dbPath = tmpDb();
  const svc = new AuthService({ dbPath });
  const first = svc.campusAuthCallback({ studentId: '20240005', name: '孙七', campusToken: 'tok-1' });
  assert.ok(first.accessToken);
  const second = svc.campusAuthCallback({ studentId: '20240005', name: '孙七', campusToken: 'tok-1' });
  assert.ok(second.accessToken, '已绑定学号应直接登录而非抛错');
  svc.close();
});

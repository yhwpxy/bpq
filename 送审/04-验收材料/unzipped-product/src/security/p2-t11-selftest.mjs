// src/security/p2-t11-selftest.mjs
// 本地运行时自检（非交付验收测试）：验证 RBAC 403 记审计、append-only 触发、脱敏。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../shared/db.mjs';
import { appendAuditLog, authorize, queryAuditByOrder, installAuditTriggers, redactAccount, maskStudentId, maskPhone, encryptSensitiveAccount } from './p2-t11-impl.mjs';

test('RBAC：student 访问 admin 资源 -> 403 并记审计', () => {
  const db = openDb(':memory:');
  const student = { id: 1, role: 'student' };
  assert.throws(() => authorize(db, student, 'admin', { objectType: 'admin.dashboard', action: 'view' }), (e) => e.statusCode === 403);
  const logs = db.prepare('SELECT * FROM audit_logs').all();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].actor_id, 1);
  assert.equal(logs[0].object_type, 'admin.dashboard');
});

test('RBAC：admin 通过、student 访问自身资源通过、未登录 401', () => {
  const db = openDb(':memory:');
  assert.doesNotThrow(() => authorize(db, { id: 2, role: 'admin' }, 'admin'));
  assert.doesNotThrow(() => authorize(db, { id: 3, role: 'student' }, 'student'));
  assert.throws(() => authorize(db, null, 'admin'), (e) => e.statusCode === 401);
});

test('审计 append-only：UPDATE/DELETE 被触发器拒绝', () => {
  const db = openDb(':memory:');
  installAuditTriggers(db);
  appendAuditLog(db, { actorId: 1, objectType: 'order', objectId: '1', orderNo: 'O1', beforeState: 'pending_payment', afterState: 'paid' });
  assert.throws(() => db.prepare('UPDATE audit_logs SET reason = ? WHERE id = 1').run('x'), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id = 1').run(), /append-only/);
  const byOrder = queryAuditByOrder(db, 'O1');
  assert.equal(byOrder.length, 1);
  assert.equal(byOrder[0].order_no, 'O1');
  assert.equal(byOrder[0].before_state, 'pending_payment');
  assert.equal(byOrder[0].after_state, 'paid');
});

test('NFR-04：敏感字段加密存储 + 响应脱敏', () => {
  const enc = encryptSensitiveAccount({ studentId: '20240001', phone: '13800138000' });
  assert.notEqual(enc.studentIdEnc, '20240001');
  assert.ok(enc.studentIdHash && enc.studentIdHash.length > 0);
  assert.ok(!enc.studentIdEnc.includes('20240001'));
  const redacted = redactAccount({ id: 1, name: '张三', role: 'student', studentId: '20240001', phone: '13800138000', credit_score: 100 });
  assert.equal(redacted.studentId, maskStudentId('20240001'));
  assert.ok(!redacted.studentId.includes('20240001'));
  assert.equal(redacted.phone, maskPhone('13800138000'));
  assert.ok(!redacted.phone.includes('13800138000'));
});

test('脱敏：短值整体遮蔽', () => {
  assert.equal(maskStudentId('ab'), '**');
  assert.equal(maskPhone('123456'), '******');
});

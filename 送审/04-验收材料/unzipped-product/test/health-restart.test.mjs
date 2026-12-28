// test/health-restart.test.mjs — AC-12 FR-16 健康检查与异常重启恢复
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openWebDb, migrateWeb } from '../src/web/db.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const PORT = 3100 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;

// 每个测试使用独立临时目录与 DB_PATH，避免跨用例共享状态（如账号 UNIQUE 冲突）。
const dirs = [];

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), 'health-'));
  dirs.push(dir);
  return join(dir, 'test.sqlite');
}

function seed(dbPath) {
  const db = openWebDb(dbPath);
  migrateWeb(db);
  const sellerId = db.prepare('INSERT INTO accounts(student_id, name, role, credit_score, created_at) VALUES(?,?,?,?,?)')
    .run('HR-SELLER', '卖家', 'student', 100, Date.now()).lastInsertRowid;
  db.prepare(`INSERT INTO products(title, description, condition, price_cents, campus, department, category, status, seller_id, stock, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run('重启恢复商品', '测试', 'good', 5000, '主校区', '计算机学院', '数码', 'published', sellerId, 5, Date.now());
  db.close();
}

function startServer(dbPath) {
  return spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: root,
    env: { ...process.env, DB_PATH: dbPath, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function stop(child) {
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGTERM');
  });
}

async function waitReady(url, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const r = await fetch(url); if (r.ok) return r; } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('server not ready: ' + url);
}

function cookieFrom(res) {
  const arr = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const sc = arr.find((c) => c.startsWith('sid='));
  return sc ? sc.split(';')[0] : '';
}

test('FR-16 /healthz 与 /readyz 返回健康状态', async () => {
  const dbPath = makeDir();
  seed(dbPath);
  const child = startServer(dbPath);
  try {
    await waitReady(`${BASE}/healthz`);
    const hz = await fetch(`${BASE}/healthz`);
    assert.equal(hz.status, 200);
    assert.deepEqual(await hz.json(), { status: 'ok' });
    const rz = await fetch(`${BASE}/readyz`);
    assert.equal(rz.status, 200);
    assert.deepEqual(await rz.json(), { status: 'ready' });
  } finally {
    await stop(child);
  }
});

test('FR-16 异常退出后可重启并从 DB_PATH 恢复会话与业务数据', async () => {
  const dbPath = makeDir();
  seed(dbPath);
  let child = startServer(dbPath);
  let sid = '';
  try {
    await waitReady(`${BASE}/healthz`);
    // 登录
    const loginRes = await fetch(`${BASE}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ studentId: 'HR-BUYER', name: '买家' }).toString(),
      redirect: 'manual',
    });
    sid = cookieFrom(loginRes);
    assert.ok(sid, '登录应签发会话 Cookie');

    // 加购 + 下单
    await fetch(`${BASE}/cart/add`, {
      method: 'POST', headers: { Cookie: sid, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ product_id: '1', quantity: '1' }).toString(), redirect: 'manual',
    });
    await fetch(`${BASE}/orders/place`, { method: 'POST', headers: { Cookie: sid }, redirect: 'manual' });

    const before = await fetch(`${BASE}/orders`, { headers: { Cookie: sid } });
    assert.equal(before.status, 200);
    assert.match(await before.text(), /重启恢复商品/);
  } finally {
    await stop(child);
  }

  // 重启（同一 DB_PATH）
  child = startServer(dbPath);
  try {
    await waitReady(`${BASE}/healthz`);
    // 会话仍有效
    const profile = await fetch(`${BASE}/profile`, { headers: { Cookie: sid } });
    assert.equal(profile.status, 200);
    assert.match(await profile.text(), /HR-BUYER|买家/);
    // 订单恢复
    const after = await fetch(`${BASE}/orders`, { headers: { Cookie: sid } });
    assert.match(await after.text(), /重启恢复商品/);
  } finally {
    await stop(child);
  }
});

test.after(() => {
  for (const d of dirs) {
    rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

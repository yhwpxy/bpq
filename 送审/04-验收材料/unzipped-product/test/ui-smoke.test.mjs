// test/ui-smoke.test.mjs — AC-11 FR-15 五个浏览器可操作页面、登录表单与移动端交互
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openWebDb, migrateWeb } from '../src/web/db.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'ui-'));
const dbPath = join(dir, 'test.sqlite');
const PORT = 4000 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;

function seed() {
  const db = openWebDb(dbPath);
  migrateWeb(db);
  const sellerId = db.prepare('INSERT INTO accounts(student_id, name, role, credit_score, created_at) VALUES(?,?,?,?,?)')
    .run('UI-SELLER', '卖家甲', 'student', 100, Date.now()).lastInsertRowid;
  const ins = db.prepare(`INSERT INTO products(title, description, condition, price_cents, campus, department, category, status, seller_id, stock, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  ins.run('二手手机 iPhone', '九成新', 'good', 200000, '主校区', '计算机学院', '数码', 'published', sellerId, 3, Date.now());
  ins.run('高等数学教材', '几乎全新', 'like_new', 1500, '东校区', '数学学院', '图书', 'published', sellerId, 5, Date.now());
  db.close();
}

function startServer() {
  return spawn(process.execPath, ['src/web/server.mjs'], {
    cwd: root,
    env: { ...process.env, DB_PATH: dbPath, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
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

let child;
test.before(async () => {
  seed();
  child = startServer();
  await waitReady(`${BASE}/healthz`);
});

test('FR-15 首页与商品列表可打开', async () => {
  const home = await fetch(`${BASE}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /校园二手/);

  const list = await fetch(`${BASE}/products`);
  assert.equal(list.status, 200);
  const html = await list.text();
  assert.match(html, /二手手机 iPhone/);
  assert.match(html, /高等数学教材/);
});

test('FR-15 商品列表页提供 name="keyword" 的可提交搜索表单', async () => {
  const res = await fetch(`${BASE}/products`);
  const html = await res.text();
  assert.match(html, /name="keyword"/);
  assert.match(html, /method="GET"/);
});

test('FR-15 keyword 搜索真实过滤 SQLite 结果', async () => {
  const res = await fetch(`${BASE}/products?keyword=教材`);
  const html = await res.text();
  assert.match(html, /高等数学教材/);
  assert.doesNotMatch(html, /二手手机 iPhone/);
});

test('FR-15 商品详情页可打开', async () => {
  const res = await fetch(`${BASE}/products/1`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /二手手机 iPhone/);
});

test('FR-15 未登录访问购物车/订单引导登录', async () => {
  const cart = await fetch(`${BASE}/cart`);
  assert.match(await cart.text(), /请先登录/);
  const orders = await fetch(`${BASE}/orders`);
  assert.match(await orders.text(), /请先登录/);
});

test('FR-15 个人中心提供学号/姓名登录表单与登录按钮', async () => {
  const res = await fetch(`${BASE}/profile`);
  const html = await res.text();
  assert.match(html, /name="studentId"/);
  assert.match(html, /name="name"/);
  assert.match(html, /登录/);
});

test('FR-15 浏览器登录建立会话后加购成功', async () => {
  const loginRes = await fetch(`${BASE}/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ studentId: 'UI-BUYER', name: '买家乙' }).toString(),
    redirect: 'manual',
  });
  const sid = cookieFrom(loginRes);
  assert.ok(sid);

  // 登录后访问购物车不再引导登录
  const cart = await fetch(`${BASE}/cart`, { headers: { Cookie: sid } });
  assert.equal(cart.status, 200);
  assert.doesNotMatch(await cart.text(), /请先登录/);

  // 加购
  const add = await fetch(`${BASE}/cart/add`, {
    method: 'POST',
    headers: { Cookie: sid, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ product_id: '1', quantity: '1' }).toString(),
    redirect: 'manual',
  });
  assert.equal(add.status, 302);

  const cartAfter = await fetch(`${BASE}/cart`, { headers: { Cookie: sid } });
  assert.match(await cartAfter.text(), /二手手机 iPhone/);
});

test('FR-15 页面具备移动端 viewport 与响应式样式', async () => {
  const res = await fetch(`${BASE}/`);
  const html = await res.text();
  assert.match(html, /name="viewport"/);
  assert.match(html, /@media \(max-width: 600px\)/);
});

test.after(async () => {
  if (child) await new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); });
  rmSync(dir, { recursive: true, force: true });
});

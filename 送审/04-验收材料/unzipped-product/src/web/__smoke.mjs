// src/web/__smoke.mjs — 本地自检：启动真实 HTTP 服务并验证
// 五页面、登录表单、搜索、可加购商品与可用的加购控件（BUG-R3-01 / BUG-R3-02 修复证据）。
import { test } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';
import { openWebDb, migrateWeb } from './db.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..');

const PORT = 32199;
const DB = join(mkdtempSync(join(tmpdir(), 'web-smoke-')), 'db.sqlite');

// 先向 SQLite 种入真实持久化商品（published），供浏览器实测「搜索前即可加购」。
function seed() {
  const db = openWebDb(DB);
  migrateWeb(db);
  const sellerId = db.prepare('INSERT INTO accounts(student_id, name, role, credit_score, created_at) VALUES(?,?,?,?,?)')
    .run('SMOKE-SELLER', '卖家甲', 'student', 100, Date.now()).lastInsertRowid;
  const ins = db.prepare(`INSERT INTO products(title, description, condition, price_cents, campus, department, category, status, seller_id, stock, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
  ins.run('二手手机 iPhone', '九成新', 'good', 200000, '主校区', '计算机学院', '数码', 'published', sellerId, 3, Date.now());
  ins.run('高等数学教材', '几乎全新', 'like_new', 1500, '东校区', '数学学院', '图书', 'published', sellerId, 5, Date.now());
  db.close();
}

function get(path, cookie) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, path, headers: cookie ? { Cookie: cookie } : {}, agent: false }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end();
  });
}

function post(path, form, cookie) {
  const body = new URLSearchParams(form).toString();
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, path, method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), ...(cookie ? { Cookie: cookie } : {}) }, agent: false }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

function cookieFrom(res) {
  return (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
}

test('web 五页面 + 可加购商品 + 加购控件 + 登录 + 搜索 + 下单 端到端', { timeout: 30000 }, async () => {
  seed();
  const child = spawn(process.execPath, [join(ROOT, 'src', 'web', 'server.mjs')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH: DB },
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c));

  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await get('/healthz'); if (r.status === 200) { ready = true; break; } } catch {}
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(ready, '服务未就绪。stderr=' + stderr);

    const home = await get('/');
    assert.equal(home.status, 200, 'home stderr=' + stderr);
    assert.match(home.body, /校园二手/);

    // BUG-R3-01：搜索前（无 keyword）应展示可加购商品。
    const products = await get('/products');
    assert.equal(products.status, 200);
    assert.match(products.body, /二手手机 iPhone/);
    assert.match(products.body, /高等数学教材/);
    // BUG-R3-02：应存在可用的加购控件（提交到 /cart/add 的表单按钮）。
    assert.match(products.body, /加入购物车/);
    assert.match(products.body, /action="\/cart\/add"/);
    assert.match(products.body, /data-action="add-to-cart"/);
    assert.match(products.body, /name="keyword"/);

    // keyword 搜索真实过滤 SQLite 结果。
    const search = await get('/products?keyword=%E6%95%99%E6%9D%90');
    assert.equal(search.status, 200);
    assert.match(search.body, /高等数学教材/);
    assert.doesNotMatch(search.body, /二手手机 iPhone/);

    const profile = await get('/profile');
    assert.equal(profile.status, 200);
    assert.match(profile.body, /name="studentId"/);
    assert.match(profile.body, /name="name"/);
    assert.match(profile.body, /登录/);

    const cartAnon = await get('/cart');
    assert.match(cartAnon.body, /请先登录/);

    const login = await post('/login', { studentId: 'SMOKE-BUYER', name: '买家乙' });
    assert.equal(login.status, 302);
    const cookie = cookieFrom(login);
    assert.match(cookie, /sid=/);

    // 加购控件真实可用：提交 product_id=1 成功加入购物车。
    const add = await post('/cart/add', { product_id: '1', quantity: '1' }, cookie);
    assert.equal(add.status, 302);
    const cart = await get('/cart', cookie);
    assert.equal(cart.status, 200);
    assert.match(cart.body, /二手手机 iPhone/);

    // 提交订单。
    const place = await post('/orders/place', {}, cookie);
    assert.equal(place.status, 302);
    const orders = await get('/orders', cookie);
    assert.equal(orders.status, 200);
    assert.match(orders.body, /二手手机 iPhone/);
  } catch (e) {
    console.error('=== child stderr ===\n' + stderr);
    throw e;
  } finally {
    child.kill('SIGKILL');
  }
});

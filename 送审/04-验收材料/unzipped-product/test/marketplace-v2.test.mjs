// test/marketplace-v2.test.mjs — v2 多角色交易闭环：卖家发布/审核、沙箱支付、发货、确认收货、评价、投诉、站内消息、下架与审计
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'market-v2-'));
const dbPath = join(dir, 'test.sqlite');
const PORT = 4500 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
let child;

async function waitReady(timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { const r = await fetch(`${BASE}/healthz`); if (r.ok) return; } catch { /* retry */ }
    await new Promise(r => setTimeout(r, 120));
  }
  throw new Error('server not ready');
}
function cookieFrom(res) {
  const arr = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const sc = arr.find(c => c.startsWith('sid='));
  return sc ? sc.split(';')[0] : '';
}
async function login(studentId, name) {
  const res = await fetch(`${BASE}/login`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ studentId, name }).toString(), redirect: 'manual' });
  const sid = cookieFrom(res);
  assert.ok(sid, `login ${studentId} 应签发会话`);
  return sid;
}
const form = (obj) => new URLSearchParams(obj).toString();
const post = (sid, path, obj = {}) => fetch(`${BASE}${path}`, { method: 'POST', headers: { Cookie: sid, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(obj), redirect: 'manual' });
const get = (sid, path) => fetch(`${BASE}${path}`, { headers: sid ? { Cookie: sid } : {} });

before(async () => {
  child = spawn(process.execPath, ['src/web/server.mjs'], { cwd: root, env: { ...process.env, DB_PATH: dbPath, PORT: String(PORT), HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  await waitReady();
});
after(async () => {
  if (child) await new Promise(r => { child.once('exit', r); child.kill('SIGTERM'); });
  rmSync(dir, { recursive: true, force: true });
});

test('v2 卖家发布（含 base64 图片）→ 待审核 → 运营通过 → 买家可见并可搜索', async () => {
  const seller = await login('V2-SELLER', '卖家同学');
  const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7nX1cAAAAASUVORK5CYII=';
  const pub = await post(seller, '/seller/publish', { title: '九成新机械键盘', description: '青轴，自提', condition: 'like_new', price: '128.50', campus: '主校区', department: '计算机学院', category: '数码', stock: '2', images: JSON.stringify([tinyPng]) });
  assert.equal(pub.status, 302);
  const sellerPage = await (await get(seller, '/seller')).text();
  assert.match(sellerPage, /九成新机械键盘/);
  assert.match(sellerPage, /待审核/);
  // 待审核商品尚不在公开列表
  assert.doesNotMatch(await (await get(null, '/products?keyword=' + encodeURIComponent('机械键盘'))).text(), /九成新机械键盘/);

  const admin = await login('admin', '运营管理员');
  const adminPage = await (await get(admin, '/admin')).text();
  const m = /\/admin\/products\/(\d+)\/approve/.exec(adminPage);
  assert.ok(m, '运营后台应显示待审核商品与通过按钮');
  const approve = await post(admin, `/admin/products/${m[1]}/approve`);
  assert.equal(approve.status, 302);
  const listHtml = await (await get(null, '/products?keyword=' + encodeURIComponent('机械键盘'))).text();
  assert.match(listHtml, /九成新机械键盘/);
  assert.match(listHtml, /¥128\.50/);
  // 图片路由可访问
  const detail = await (await get(null, `/products/${m[1]}`)).text();
  const img = /\/images\/(\d+)/.exec(detail);
  assert.ok(img, '详情页应展示已上传图片');
  const imageRes = await fetch(`${BASE}/images/${img[1]}`);
  assert.equal(imageRes.status, 200);
  assert.match(imageRes.headers.get('content-type') || '', /^image\//);
});

test('v2 买家下单 → 沙箱支付（幂等）→ 卖家发货 → 确认收货 → 评价 → 商品详情展示评价', async () => {
  const admin = await login('admin', '运营管理员');
  const seller = await login('V2-SELLER', '卖家同学');
  const buyer = await login('V2-BUYER', '买家同学');
  const list = await (await get(null, '/products')).text();
  const pid = /data-product-id="(\d+)"/.exec(list)?.[1];
  assert.ok(pid);
  const add = await post(buyer, '/cart/add', { product_id: pid, quantity: '1' });
  assert.equal(add.status, 302);
  const place = await post(buyer, '/orders/place');
  assert.equal(place.status, 302);
  const ordersHtml = await (await get(buyer, '/orders')).text();
  assert.match(ordersHtml, /待付款/);
  const oid = /\/pay\/(\d+)/.exec(ordersHtml)?.[1];
  assert.ok(oid, '待付款订单应有支付入口');
  assert.match(await (await get(buyer, `/pay/${oid}`)).text(), /收银台/);
  const pay1 = await post(buyer, `/pay/${oid}`);
  assert.equal(pay1.status, 302);
  const pay2 = await post(buyer, `/pay/${oid}`); // 重复回调：幂等，不重复入账
  assert.equal(pay2.status, 302);
  const paidHtml = await (await get(buyer, '/orders')).text();
  assert.match(paidHtml, /已付款/);

  // 卖家看到待发货订单并发货
  const sellerHtml = await (await get(seller, '/seller')).text();
  assert.match(sellerHtml, new RegExp(`/seller/orders/${oid}/ship`));
  assert.equal((await post(seller, `/seller/orders/${oid}/ship`)).status, 302);
  assert.match(await (await get(buyer, '/orders')).text(), /待交付/);

  // 买家确认收货
  assert.equal((await post(buyer, `/orders/${oid}/confirm`)).status, 302);
  assert.match(await (await get(buyer, '/orders')).text(), /已完成/);

  // 评价（同一订单只能评价一次）
  const review = await post(buyer, `/orders/${oid}/review`, { rating: '5', body: '成色很好，卖家爽快' });
  assert.equal(review.status, 302);
  const dup = await post(buyer, `/orders/${oid}/review`, { rating: '1', body: '重复评价' });
  assert.equal(dup.status, 409);
  const detail = await (await get(null, `/products/${pid}`)).text();
  assert.match(detail, /成色很好，卖家爽快/);
  assert.match(detail, /★★★★★/);

  // 审计里记录了支付与评价
  const adminHtml = await (await get(admin, '/admin')).text();
  assert.match(adminHtml, /payment\.sandbox/);
  assert.match(adminHtml, /order\.review/);
});

test('v2 站内消息按订单隔离；投诉 → 运营处理；下架后不可购买；越权 403 并记审计', async () => {
  const admin = await login('admin', '运营管理员');
  const buyer = await login('V2-BUYER', '买家同学');
  const seller = await login('V2-SELLER', '卖家同学');
  const outsider = await login('V2-OUTSIDER', '路人同学');

  const ordersHtml = await (await get(buyer, '/orders')).text();
  const oid = /messages\?order=(\d+)/.exec(ordersHtml)?.[1];
  assert.ok(oid, '订单应有联系卖家入口');
  assert.equal((await post(buyer, '/messages', { order_id: oid, body: '什么时候方便自提？' })).status, 302);
  assert.match(await (await get(seller, `/messages?order=${oid}`)).text(), /什么时候方便自提/);
  // 非参与人看不到会话
  assert.match(await (await get(outsider, `/messages?order=${oid}`)).text(), /无权查看/);

  // 投诉 + 运营处理
  const list = await (await get(null, '/products')).text();
  const pid = /data-product-id="(\d+)"/.exec(list)?.[1];
  assert.equal((await post(buyer, '/complaints', { product_id: pid, reason: '描述与实际不符' })).status, 302);
  assert.match(await (await get(buyer, '/complaints')).text(), /描述与实际不符/);
  const adminHtml = await (await get(admin, '/admin')).text();
  const cid = /\/admin\/complaints\/(\d+)\/resolve/.exec(adminHtml)?.[1];
  assert.ok(cid, '运营后台应显示待处理投诉');
  assert.equal((await post(admin, `/admin/complaints/${cid}/resolve`, { resolution: '已核实并提醒卖家' })).status, 302);
  assert.match(await (await get(buyer, '/complaints')).text(), /已核实并提醒卖家/);

  // 运营下架商品 → 公开列表不可见、加购 404
  const off = await post(admin, `/admin/products/${pid}/off`, { reason: '演示下架' });
  assert.equal(off.status, 302);
  assert.doesNotMatch(await (await get(null, '/products')).text(), new RegExp(`data-product-id="${pid}"`));
  assert.equal((await post(buyer, '/cart/add', { product_id: pid, quantity: '1' })).status, 404);

  // 越权访问运营接口 → 403 + 审计
  const denied = await post(outsider, `/admin/products/${pid}/approve`);
  assert.equal(denied.status, 403);
  const adminAfter = await (await get(admin, '/admin')).text();
  assert.match(adminAfter, /admin\.denied/);
});

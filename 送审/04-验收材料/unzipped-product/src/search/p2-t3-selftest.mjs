// src/search/p2-t3-selftest.mjs
// P2.T3 本地自检：在真实 SQLite（内存）上执行迁移，验证组合筛选/排序/分页与索引查询。
// 非交付测试文件（不属于 test/**），仅用于本节点语法与行为自检。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { openDb } from '../shared/db.mjs';
import { searchProducts, buildSearchPlan, countPublished, createSearchEngine } from './p2-t3-impl.mjs';

function seed(db) {
  // 满足外键约束：先建立 seller 账号（schema 要求 student_id_hash 唯一、student_id_enc/name 非空）。
  const insAcc = db.prepare(
    `INSERT INTO accounts (student_id_hash, student_id_enc, name, created_at) VALUES (?, ?, ?, ?)`
  );
  insAcc.run('h1', 'enc1', '张三', Date.now());
  insAcc.run('h2', 'enc2', '李四', Date.now());
  insAcc.run('h3', 'enc3', '王五', Date.now());

  const now = Date.now();
  const ins = db.prepare(
    `INSERT INTO products (seller_id, title, description, condition, category, dept, campus, price_cents, status, created_at, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const rows = [
    [1, '二手微积分教材', '同济高数第七版', '九成新', '教材', '数学学院', '主校区', 3000, 'published', now - 3000, now - 3000],
    [1, '自行车 24 寸', '代步通勤', '八成新', '出行', '计算机学院', '东校区', 15000, 'published', now - 2000, now - 2000],
    [2, 'iPad 平板', '看网课', '九成新', '数码', '计算机学院', '主校区', 120000, 'published', now - 1000, now - 1000],
    [2, '台灯', '护眼', '全新', '生活', '数学学院', '主校区', 2500, 'pending', now - 500, null],
    [3, '篮球', '斯伯丁', '七成新', '体育', '物理学院', '西校区', 8000, 'published', now - 400, now - 400],
  ];
  for (const r of rows) ins.run(...r);
  rows.forEach((r, i) => {
    db.prepare('INSERT OR IGNORE INTO inventory (product_id, quantity, reserved) VALUES (?, 1, 0)').run(i + 1);
  });
}

test('buildSearchPlan 组合筛选参数化 + 排序白名单', () => {
  const plan = buildSearchPlan({ keyword: '教材', category: '教材', dept: '数学学院', minCents: 1000, maxCents: 5000, sort: 'price_asc' });
  assert.equal(plan.where, 'p.status = ? AND (p.title LIKE ? OR p.description LIKE ?) AND p.category = ? AND p.dept = ? AND p.price_cents >= ? AND p.price_cents <= ?');
  assert.equal(plan.orderBy, 'p.price_cents ASC, p.id ASC');
  // 排序字段不在白名单时回退到 newest（防注入）
  const fallback = buildSearchPlan({ sort: 'hacked; DROP TABLE products' });
  assert.equal(fallback.orderBy, 'p.created_at DESC, p.id DESC');
});

test('searchProducts 按关键词/分类/院系/价格区间组合筛选并排序', () => {
  const db = openDb(':memory:');
  seed(db);

  let r = searchProducts(db, { keyword: '教材' });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].title, '二手微积分教材');

  r = searchProducts(db, { category: '数码' });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].title, 'iPad 平板');

  r = searchProducts(db, { dept: '计算机学院' });
  assert.equal(r.total, 2);

  // 已发布且价格 <= 10000 分：教材(3000) + 篮球(8000)
  r = searchProducts(db, { maxCents: 10000 });
  assert.equal(r.total, 2);

  r = searchProducts(db, { dept: '计算机学院', maxCents: 20000 });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].title, '自行车 24 寸');

  r = searchProducts(db, { sort: 'price_asc', limit: 10 });
  assert.equal(r.items[0].priceCents, 3000);

  r = searchProducts(db, {});
  assert.equal(r.items[0].title, '篮球');

  r = searchProducts(db, { keyword: '台灯' });
  assert.equal(r.total, 0);

  assert.equal(countPublished(db), 4);
  db.close();
});

test('searchProducts 分页与 total', () => {
  const db = openDb(':memory:');
  seed(db);
  const r = searchProducts(db, { limit: 2, offset: 2, sort: 'newest' });
  assert.equal(r.total, 4);
  assert.equal(r.items.length, 2);
  assert.equal(r.page.limit, 2);
  assert.equal(r.page.offset, 2);
  db.close();
});

test('createSearchEngine 绑定实例（search/list/countPublished）', () => {
  const db = openDb(':memory:');
  seed(db);
  const engine = createSearchEngine(db);
  const items = engine.list({ keyword: '教材' });
  assert.equal(items.length, 1);
  assert.equal(items[0].title, '二手微积分教材');
  assert.equal(engine.countPublished(), 4);
  db.close();
});

test('关键词与文本过滤值规范化（空白裁剪）', () => {
  const db = openDb(':memory:');
  seed(db);
  let r = searchProducts(db, { keyword: '  教材  ' });
  assert.equal(r.total, 1);
  r = searchProducts(db, { category: ' 数码 ', dept: ' 计算机学院 ' });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].title, 'iPad 平板');
  db.close();
});

test('价格区间非法输入抛出 DomainError', () => {
  const db = openDb(':memory:');
  seed(db);
  assert.throws(() => searchProducts(db, { minCents: 5000, maxCents: 1000 }), (e) => e.code === 1001);
  // 负数 / 非整数分同样拒绝（NFR-02）
  assert.throws(() => searchProducts(db, { minCents: -1 }), (e) => e.code === 1001);
  assert.throws(() => searchProducts(db, { maxCents: 1.5 }), (e) => e.code === 1001);
  db.close();
});

test('NFR-01：万级商品 SQLite 索引搜索 p95 < 300ms（自检抽样）', () => {
  const db = openDb(':memory:');
  const now = Date.now();
  db.prepare('INSERT INTO accounts (student_id_hash, student_id_enc, name, created_at) VALUES (?, ?, ?, ?)')
    .run('perf1', 'enc-p', '性能卖家', now);
  const sellerId = 1;

  db.exec('BEGIN IMMEDIATE');
  const ins = db.prepare(
    `INSERT INTO products (seller_id, title, description, condition, category, dept, campus, price_cents, status, created_at, published_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const depts = ['计算机学院', '数学学院', '物理学院', '外国语学院'];
  const cats = ['教材', '数码', '生活', '体育'];
  for (let i = 0; i < 10000; i++) {
    ins.run(
      sellerId,
      `商品 ${i} 关键词素材`,
      `描述 ${i}`,
      '九成新',
      cats[i % cats.length],
      depts[i % depts.length],
      '主校区',
      1000 + (i % 100000),
      'published',
      now - i,
      now - i,
    );
  }
  db.exec('COMMIT');

  const engine = createSearchEngine(db);
  const samples = [
    { category: '数码', dept: '计算机学院', minCents: 1000, maxCents: 50000, sort: 'price_asc' },
    { keyword: '关键词', category: '教材', dept: '数学学院' },
    { keyword: '素材', sort: 'newest', limit: 20, offset: 0 },
    { dept: '物理学院', minCents: 0, maxCents: 100000 },
  ];

  const latencies = [];
  for (let i = 0; i < 20; i++) {
    const q = samples[i % samples.length];
    const t0 = process.hrtime.bigint();
    engine.search(q);
    const t1 = process.hrtime.bigint();
    latencies.push(Number(t1 - t0) / 1e6); // ms
  }
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? latencies[latencies.length - 1];

  // 自检：p95 远低于 300ms（CI 波动下仍留足余量，仅做冒烟性断言）。
  assert.ok(p95 < 300, `p95 应 < 300ms，实测 ${p95.toFixed(2)}ms`);
  db.close();
});

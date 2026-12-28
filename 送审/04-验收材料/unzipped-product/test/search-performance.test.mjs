// test/search-performance.test.mjs — AC-15 NFR-01 万级 SQLite 商品索引搜索 p95 与排序
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { searchProducts } from '../src/search/p2-t3-impl.mjs';

const dir = mkdtempSync(join(tmpdir(), 'perf-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

const N = 10000;
const SELLER = data.loginByStudentId({ studentId: 'PERF-SELLER', name: '卖家' }).account;

test('NFR-01 插入 1 万条商品后索引搜索 p95 < 300ms', () => {
  const depts = ['计算机学院', '数学学院', '艺术学院', '文学院', '体育学院'];
  const cats = ['数码', '图书', '乐器', '服饰', '生活'];
  const ins = db.prepare(
    `INSERT INTO products (seller_id, title, description, condition, category, dept, campus, price_cents, status, created_at)
     VALUES (?, ?, ?, 'good', ?, ?, '主校区', ?, 'published', ?)`
  );
  db.exec('BEGIN');
  const base = Date.now();
  for (let i = 0; i < N; i++) {
    ins.run(
      SELLER.id,
      `商品 ${i} 关键词${i % 100}`,
      `描述 ${i} 内容 ${i % 50}`,
      cats[i % cats.length],
      depts[i % depts.length],
      (i % 100000) + 100,
      base - (N - i), // 发布时间递增
    );
  }
  db.exec('COMMIT');
  assert.equal(searchProducts(db, { limit: 100 }).total, N);

  // 多次关键词 + 分类 + 价格区间组合搜索，统计耗时
  const samples = [];
  for (let k = 0; k < 30; k++) {
    const t0 = process.hrtime.bigint();
    searchProducts(db, {
      keyword: `关键词${k % 100}`,
      category: cats[k % cats.length],
      minCents: 0,
      maxCents: 100000,
      sort: 'newest',
      limit: 50,
    });
    const t1 = process.hrtime.bigint();
    samples.push(Number(t1 - t0) / 1e6);
  }
  samples.sort((a, b) => a - b);
  const p95 = samples[Math.floor(samples.length * 0.95)];
  assert.ok(p95 < 300, `p95 耗时 ${p95.toFixed(2)}ms 应 < 300ms`);

  // 排序正确性：newest 按 created_at 降序
  const res = searchProducts(db, { sort: 'newest', limit: 50 }).items;
  for (let i = 1; i < res.length; i++) {
    assert.ok(res[i - 1].createdAt >= res[i].createdAt);
  }
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

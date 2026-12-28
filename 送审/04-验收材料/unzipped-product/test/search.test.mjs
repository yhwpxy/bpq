// test/search.test.mjs — AC-03 FR-03 SQLite 索引组合筛选与排序
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import { searchProducts, countPublished } from '../src/search/p2-t3-impl.mjs';
import { PRODUCT_STATUS } from '../src/shared/constants.mjs';

const dir = mkdtempSync(join(tmpdir(), 'search-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

function seed() {
  const seller = data.loginByStudentId({ studentId: 'SELLER1', name: '卖家', dept: '计算机学院', campus: '主校区' }).account;
  const items = [
    { title: 'iPhone 13 二手', category: '数码', dept: '计算机学院', priceCents: 400000 },
    { title: '高等数学教材', category: '图书', dept: '数学学院', priceCents: 2000 },
    { title: '机械键盘', category: '数码', dept: '计算机学院', priceCents: 25000 },
    { title: '线性代数教材', category: '图书', dept: '数学学院', priceCents: 1500 },
    { title: '吉他', category: '乐器', dept: '艺术学院', priceCents: 50000 },
  ];
  for (const it of items) {
    data.createProduct({
      sellerId: seller.id, title: it.title, description: it.title + ' 描述', condition: 'good',
      category: it.category, dept: it.dept, campus: '主校区', priceCents: it.priceCents,
      status: PRODUCT_STATUS.PUBLISHED,
    });
  }
}

seed();

test('FR-03 关键词筛选基于 SQLite 查询', () => {
  const r = searchProducts(db, { keyword: '教材' });
  assert.equal(r.total, 2);
  assert.ok(r.items.every((p) => p.title.includes('教材')));
});

test('FR-03 分类 + 院系组合筛选', () => {
  const r = searchProducts(db, { category: '数码', dept: '计算机学院' });
  assert.equal(r.total, 2);
  assert.ok(r.items.every((p) => p.category === '数码' && p.dept === '计算机学院'));
});

test('FR-03 价格区间筛选', () => {
  const r = searchProducts(db, { minCents: 10000, maxCents: 100000 });
  assert.equal(r.total, 2);
  assert.ok(r.items.every((p) => p.priceCents >= 10000 && p.priceCents <= 100000));
});

test('FR-03 按发布时间与价格排序', () => {
  const byNewest = searchProducts(db, { sort: 'newest' }).items;
  for (let i = 1; i < byNewest.length; i++) {
    assert.ok(byNewest[i - 1].createdAt >= byNewest[i].createdAt);
  }
  const byPrice = searchProducts(db, { sort: 'price_asc' }).items;
  for (let i = 1; i < byPrice.length; i++) {
    assert.ok(byPrice[i - 1].priceCents <= byPrice[i].priceCents);
  }
});

test('FR-03 组合筛选（关键词+分类+价格区间）', () => {
  const r = searchProducts(db, { keyword: '键盘', category: '数码', minCents: 10000, maxCents: 50000 });
  assert.equal(r.total, 1);
  assert.equal(r.items[0].title, '机械键盘');
});

test('FR-03 已发布商品计数来自 SQLite 聚合', () => {
  assert.equal(countPublished(db), 5);
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

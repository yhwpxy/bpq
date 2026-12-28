// src/catalog/__selfcheck.mjs
// P2.T2 本地自检（非交付测试，属于 fileScope 内的自检工件）。
// 验证：金额整数分、图片压缩与存储、九张上限、5MB 上限、事务落库与回读。
// 使用 node --test 运行。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../shared/db.mjs';
import { yuanToCents, formatCents } from '../shared/money.mjs';
import { CatalogPublishService, MAX_IMAGES } from './p2-t2-impl.mjs';

function seedSeller(db, hash, enc, name) {
  db.prepare(
    'INSERT INTO accounts (student_id_hash, student_id_enc, name, role, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(hash, enc, name, 'student', Date.now());
}

test('金额整数分：元 -> 分 精确转换（NFR-02）', () => {
  assert.equal(yuanToCents('12.34'), 1234);
  assert.equal(yuanToCents('0.05'), 5);
  assert.equal(yuanToCents('100'), 10000);
  assert.equal(formatCents(1234), '12.34');
});

test('发布商品：压缩图片、落库、回读（真实 SQLite）', async () => {
  const db = openDb(':memory:');
  seedSeller(db, 'h1', 'e1', '张三');
  const seller = { id: 1 };

  const svc = new CatalogPublishService({ db });
  const bigBuf = Buffer.alloc(64 * 1024, 0xAB); // 高度可压缩
  const res = await svc.publish({
    seller,
    input: {
      title: '二手高等数学教材',
      description: '九成新，无笔记',
      condition: 'like_new',
      price: '25.50',
      campus: '东校区',
    },
    images: [
      { buffer: bigBuf, mime: 'image/jpeg' },
      { buffer: Buffer.from('hello webp', 'utf8'), mime: 'image/webp' },
    ],
  });
  assert.equal(res.ok, true, res.error);
  assert.ok(res.product.id > 0);
  assert.equal(res.product.priceCents, 2550);
  assert.equal(res.product.condition, 'like_new');
  assert.equal(res.imageKeys.length, 2);

  const p = svc.getProduct(res.product.id);
  assert.equal(p.images.length, 2);
  assert.ok(p.images[0].key.startsWith('media:'));

  const orig = await svc.mediaStore.readOriginal(p.images[0].key);
  assert.equal(orig.length, bigBuf.length);
  assert.ok(orig.equals(bigBuf));
});

test('九张上限与 5MB 上限拒绝（FR-02 约束）', async () => {
  const db = openDb(':memory:');
  seedSeller(db, 'h2', 'e2', '李四');
  const svc = new CatalogPublishService({ db });
  const seller = { id: 1 };

  const tenImages = Array.from({ length: MAX_IMAGES + 1 }, () => ({
    buffer: Buffer.from('x', 'utf8'),
    mime: 'image/png',
  }));
  const over = await svc.publish({
    seller,
    input: { title: 't', description: '', condition: 'good', price: '1.00', campus: 'c' },
    images: tenImages,
  });
  assert.equal(over.ok, false);
  assert.match(over.error, /最多上传/);

  const big = await svc.publish({
    seller,
    input: { title: 't', description: '', condition: 'good', price: '1.00', campus: 'c' },
    images: [{ buffer: Buffer.alloc(5 * 1024 * 1024 + 1), mime: 'image/jpeg' }],
  });
  assert.equal(big.ok, false);
  assert.match(big.error, /不得超过/);
});

test('发布输入校验：非法成色/价格/空标题', async () => {
  const db = openDb(':memory:');
  seedSeller(db, 'h3', 'e3', '王五');
  const svc = new CatalogPublishService({ db });
  const seller = { id: 1 };

  const badCondition = await svc.publish({
    seller,
    input: { title: 't', description: '', condition: 'unknown', price: '1.00', campus: 'c' },
  });
  assert.equal(badCondition.ok, false);
  assert.match(badCondition.error, /成色/);

  const badPrice = await svc.publish({
    seller,
    input: { title: 't', description: '', condition: 'good', price: '0', campus: 'c' },
  });
  assert.equal(badPrice.ok, false);

  const noTitle = await svc.publish({
    seller,
    input: { title: '  ', description: '', condition: 'good', price: '1.00', campus: 'c' },
  });
  assert.equal(noTitle.ok, false);
  assert.match(noTitle.error, /标题/);
});

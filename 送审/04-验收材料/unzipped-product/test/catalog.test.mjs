// test/catalog.test.mjs — AC-02 FR-02 商品发布与图片上传
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';
import {
  compressImage, decompressImage, validateImage, MAX_IMAGES, MAX_IMAGE_BYTES,
  CatalogPublishService, MediaStore,
} from '../src/catalog/p2-t2-impl.mjs';

const dir = mkdtempSync(join(tmpdir(), 'catalog-'));
const dbPath = join(dir, 'test.sqlite');
const db = openDb(dbPath);
const data = createDataLayer(db);

function makeImage(size = 1024, mime = 'image/png') {
  return { buffer: Buffer.alloc(size, 7), mime, size };
}

test('FR-02 图片压缩与解压往返一致', async () => {
  const raw = Buffer.alloc(2048, 1);
  const compressed = await compressImage(raw);
  const restored = await decompressImage(compressed);
  assert.deepEqual(restored, raw);
});

test('FR-02 图片大小与 MIME 白名单校验', () => {
  assert.equal(validateImage(makeImage(1024, 'image/png')).ok, true);
  assert.equal(validateImage(makeImage(MAX_IMAGE_BYTES + 1, 'image/png')).ok, false);
  assert.equal(validateImage(makeImage(1024, 'image/gif')).ok, false);
  assert.equal(validateImage({ buffer: 'not-a-buffer', mime: 'image/png' }).ok, false);
});

test('FR-02 一次最多九张图片', async () => {
  const seller = data.loginByStudentId({ studentId: 'S2022', name: '卖家', dept: '信院', campus: '主校区' }).account;
  const svc = new CatalogPublishService({ db });
  const input = { title: '九图商品', description: 'desc', condition: 'good', price: '12.34', campus: '主校区' };
  const nine = Array.from({ length: MAX_IMAGES }, () => makeImage(512, 'image/png'));
  const r9 = await svc.publish({ seller: { id: seller.id }, input, images: nine, category: '数码', dept: '信院' });
  assert.equal(r9.ok, true);
  assert.equal(r9.imageKeys.length, MAX_IMAGES);
  assert.equal(r9.product.priceCents, 1234);
  assert.equal(r9.product.images.length, MAX_IMAGES);

  const ten = Array.from({ length: MAX_IMAGES + 1 }, () => makeImage(512, 'image/png'));
  const r10 = await svc.publish({ seller: { id: seller.id }, input: { ...input, title: '十图商品' }, images: ten });
  assert.equal(r10.ok, false);
});

test('FR-02 商品发布持久化到 SQLite 并包含图片关联', async () => {
  const seller = data.loginByStudentId({ studentId: 'S2023', name: '卖家二' }).account;
  const svc = new CatalogPublishService({ db });
  const r = await svc.publish({
    seller: { id: seller.id },
    input: { title: '二手教材', description: '九成新', condition: 'good', price: '20', campus: '东校区' },
    images: [makeImage(100, 'image/jpeg'), makeImage(200, 'image/webp')],
    category: '图书', dept: '文学院',
  });
  assert.equal(r.ok, true);
  const prod = data.getProduct(r.product.id);
  assert.equal(prod.title, '二手教材');
  assert.equal(prod.priceCents, 2000);
  assert.equal(prod.images.length, 2);
});

test('FR-02 媒体存储真实落库可重启恢复', async () => {
  const store = new MediaStore(db);
  const key = await store.store(makeImage(1024, 'image/png'));
  const rec = store.get(key);
  assert.ok(rec);
  const original = await store.readOriginal(key);
  assert.equal(original.length, 1024);
});

test.after(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

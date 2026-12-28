// test/concurrency.test.mjs — AC-14 NFR-03 / NFR-05 / FR-04 并发下单 SQLite 事务不超卖
// 使用多个独立 worker 连接同一 SQLite 文件，模拟并发下单；下单在 SQLite 写事务内
// 原子预占库存，库存不足必须拒绝，不得超卖。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/shared/db.mjs';
import { createDataLayer } from '../src/data/index.mjs';

const dir = mkdtempSync(join(tmpdir(), 'conc-'));
const dbPath = join(dir, 'test.sqlite');
const modUrl = new URL('../src/data/orders.mjs', import.meta.url).href;

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
(async () => {
  const mod = await import(workerData.modUrl);
  const db = new DatabaseSync(workerData.dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  let result;
  try {
    mod.placeOrder(db, workerData.buyerId, [{ productId: workerData.productId, quantity: workerData.quantity }]);
    result = { ok: true };
  } catch (e) {
    result = { ok: false, code: e.code ?? null };
  } finally {
    try { db.close(); } catch {}
  }
  // 先关闭连接，再回报结果，避免父进程在连接尚未释放时复查。
  parentPort.postMessage(result);
})();
`;

function runWorker(buyerId, productId, quantity) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER_SOURCE, { eval: true, workerData: { modUrl, dbPath, buyerId, productId, quantity } });
    w.once('message', resolve);
    w.once('error', reject);
  });
}

/** 复查时使用只读连接（不重设 journal_mode，避免瞬时独占锁竞争）。 */
function openVerify() {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

test('NFR-05 / FR-04 20 并发下单不超卖', async () => {
  const db = openDb(dbPath);
  const data = createDataLayer(db);
  const seller = data.loginByStudentId({ studentId: 'CONC-SELLER', name: '卖家' }).account;
  const product = data.createProduct({
    sellerId: seller.id, title: '抢手货', description: '', condition: 'good',
    category: '数码', dept: '计算机', campus: '主校区', priceCents: 10000, status: 'published',
  });
  data.setInventory(product.id, 5); // 仅 5 件
  // 预创建 20 个买家账号
  const buyers = [];
  for (let i = 0; i < 20; i++) {
    buyers.push(data.loginByStudentId({ studentId: `CONC-BUYER-${i}`, name: `买家${i}` }).account.id);
  }
  db.close();

  // 20 个独立连接并发下单，每人 1 件
  const results = await Promise.all(buyers.map((bid) => runWorker(bid, product.id, 1)));
  const ok = results.filter((r) => r.ok).length;
  const fail = results.filter((r) => !r.ok).length;

  assert.equal(ok, 5, `恰好 5 单成功，实际 ${ok}`);
  assert.equal(fail, 15, `恰好 15 单被拒，实际 ${fail}`);

  // 校验库存未超卖
  const db2 = openVerify();
  const inv = db2.prepare('SELECT quantity, reserved FROM inventory WHERE product_id = ?').get(product.id);
  assert.equal(Number(inv.reserved), 5);
  assert.equal(Number(inv.quantity) - Number(inv.reserved), 0);
  // 订单数量恰好为 5
  const orderCount = db2.prepare('SELECT COUNT(*) AS c FROM orders').get().c;
  assert.equal(Number(orderCount), 5);
  db2.close();
});

test.after(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

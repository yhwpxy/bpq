// src/web/db.mjs — Web 入口专用 SQLite 打开与幂等迁移（v2 多角色交易闭环）
// 覆盖：账号/会话、商品/图片、库存、购物车、订单、支付（沙箱）、评价、投诉、站内消息、审计日志。
import { DatabaseSync } from 'node:sqlite';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DB_PATH = join(__dirname, '..', '..', 'data.sqlite');

export function openWebDb(dbPath) {
  const path = dbPath || process.env.DB_PATH || DEFAULT_DB_PATH;
  const db = new DatabaseSync(path);
  // busy_timeout 必须先于 journal_mode 设置，避免多连接并发时的 SQLITE_BUSY。
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

export function migrateWeb(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      phone_enc TEXT,
      role TEXT NOT NULL DEFAULT 'student',
      credit_score INTEGER NOT NULL DEFAULT 100,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      condition TEXT NOT NULL DEFAULT 'good',
      price_cents INTEGER NOT NULL,
      campus TEXT NOT NULL,
      department TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published',
      seller_id INTEGER NOT NULL,
      stock INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      status_reason TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS product_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      mime TEXT NOT NULL DEFAULT 'image/jpeg',
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      UNIQUE(account_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT NOT NULL UNIQUE,
      buyer_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_payment',
      total_cents INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      price_cents INTEGER NOT NULL,
      quantity INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL UNIQUE,
      amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'succeeded',
      idem_key TEXT NOT NULL UNIQUE,
      paid_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      reviewer_id INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      UNIQUE(order_id, reviewer_id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reporter_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL,
      resolved_at INTEGER,
      resolution TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      actor_name TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      target TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_products_status_created ON products(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_products_price ON products(price_cents);
    CREATE INDEX IF NOT EXISTS idx_products_department ON products(department);
    CREATE INDEX IF NOT EXISTS idx_products_seller ON products(seller_id);
    CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders(buyer_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cart_account ON cart_items(account_id);
    CREATE INDEX IF NOT EXISTS idx_images_product ON product_images(product_id);
    CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
    CREATE INDEX IF NOT EXISTS idx_messages_order ON messages(order_id);
    CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status, created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
  `);
}

/** 记录一条审计日志（只追加）。 */
export function audit(db, actor, action, target = '', detail = '') {
  db.prepare(
    'INSERT INTO audit_logs(actor_id, actor_name, action, target, detail, created_at) VALUES(?,?,?,?,?,?)'
  ).run(actor ? Number(actor.account_id ?? actor.id ?? 0) || null : null, actor ? String(actor.name ?? '') : 'system', action, String(target), String(detail).slice(0, 500), Date.now());
}

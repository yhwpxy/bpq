// src/shared/schema.mjs
// SQLite 幂等迁移 schema 定义（NFR-07 / FR-01 / FR-06 / FR-16）。
// 全部核心业务状态持久化，含真实表、约束、索引。
// 至少覆盖：账号/会话、商品/库存、订单/支付 三类及以上用户表。

export const SCHEMA_VERSION = 1;

// 迁移按版本号递增，每项为 SQL 语句数组（幂等）。
export const MIGRATIONS = {
  1: [
    // ---- 账号 / 会话 ----
    `CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id_hash TEXT NOT NULL UNIQUE,
      student_id_enc TEXT NOT NULL,
      name TEXT NOT NULL,
      phone_enc TEXT,
      role TEXT NOT NULL DEFAULT 'student',
      dept TEXT,
      campus TEXT,
      credit_score INTEGER NOT NULL DEFAULT 100,
      created_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      account_id INTEGER NOT NULL,
      refresh_token_hash TEXT,
      expires_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id)`,

    // ---- 商品 / 库存 ----
    `CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      condition TEXT,
      category TEXT,
      dept TEXT,
      campus TEXT,
      price_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      published_at INTEGER,
      FOREIGN KEY (seller_id) REFERENCES accounts(id)
    )`,
    `CREATE TABLE IF NOT EXISTS product_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      image_key TEXT NOT NULL,
      position INTEGER NOT NULL,
      size_bytes INTEGER NOT NULL,
      FOREIGN KEY (product_id) REFERENCES products(id)
    )`,
    `CREATE TABLE IF NOT EXISTS inventory (
      product_id INTEGER PRIMARY KEY,
      quantity INTEGER NOT NULL,
      reserved INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (product_id) REFERENCES products(id)
    )`,

    // ---- 购物车 ----
    `CREATE TABLE IF NOT EXISTS cart_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (account_id, product_id)
    )`,

    // ---- 订单 / 支付 ----
    `CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT NOT NULL UNIQUE,
      buyer_id INTEGER NOT NULL,
      seller_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_payment',
      total_cents INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      paid_at INTEGER,
      completed_at INTEGER,
      FOREIGN KEY (buyer_id) REFERENCES accounts(id),
      FOREIGN KEY (seller_id) REFERENCES accounts(id)
    )`,
    `CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      price_cents INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    )`,
    `CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      callback_token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      amount_cents INTEGER NOT NULL,
      signature TEXT,
      created_at INTEGER NOT NULL,
      callback_at INTEGER,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    )`,
    `CREATE TABLE IF NOT EXISTS refunds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      retry_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    )`,

    // ---- 评价 / 投诉 / 消息 ----
    `CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      reviewer_id INTEGER NOT NULL,
      reviewee_id INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      comment TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE (order_id, reviewer_id)
    )`,
    `CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      complainant_id INTEGER NOT NULL,
      target_type TEXT NOT NULL,
      target_id INTEGER NOT NULL,
      order_id INTEGER,
      reason TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      sla_deadline INTEGER NOT NULL,
      escalated_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      sender_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(id)
    )`,

    // ---- 审计（只允许追加，FR-14） ----
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_id INTEGER,
      object_type TEXT NOT NULL,
      object_id TEXT NOT NULL,
      order_no TEXT,
      before_state TEXT,
      after_state TEXT,
      reason TEXT,
      created_at INTEGER NOT NULL
    )`,

    // ---- 搜索/筛选索引（FR-03 / NFR-01） ----
    `CREATE INDEX IF NOT EXISTS idx_products_title ON products(title)`,
    `CREATE INDEX IF NOT EXISTS idx_products_category ON products(category)`,
    `CREATE INDEX IF NOT EXISTS idx_products_dept ON products(dept)`,
    `CREATE INDEX IF NOT EXISTS idx_products_price ON products(price_cents)`,
    `CREATE INDEX IF NOT EXISTS idx_products_created ON products(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_products_status ON products(status)`,
    `CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders(buyer_id)`,
    `CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status)`,
    `CREATE INDEX IF NOT EXISTS idx_audit_order ON audit_logs(order_no)`,
    `CREATE INDEX IF NOT EXISTS idx_messages_order ON messages(order_id)`,
  ],
};

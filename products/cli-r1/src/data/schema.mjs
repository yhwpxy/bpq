/**
 * SQLite 数据模型（NFR-02 / NFR-03 / NFR-07）。
 *
 * - 15 张业务表与 `TABLES` 完全一致，列/CHECK/UNIQUE/外键/索引遵循 `src/shared/contracts.md §3`；
 * - 所有金额列 `*_cents` 均为 INTEGER，并以 `typeof(col) = 'integer'` 兜底拒绝浮点写入（NFR-02）；
 * - 审计表 `audit_logs` 通过 BEFORE UPDATE/DELETE 触发器强制只追加；
 * - 商品关键词检索使用 FTS5 trigram 外部内容虚表 `products_fts`（触发器同步）。
 */
import { TABLES } from '../shared/constants.mjs';
import { INDEXES_AND_TRIGGERS } from './schema-indexes.mjs';

/** 当前代码期望的最高迁移版本。 */
export const SCHEMA_VERSION = 1;

export const CREATE_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`;

const USERS = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  student_id_enc TEXT NOT NULL,
  student_id_hash TEXT NOT NULL UNIQUE,
  student_id_masked TEXT NOT NULL,
  name TEXT NOT NULL,
  phone_enc TEXT,
  phone_hash TEXT,
  phone_masked TEXT,
  role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
  credit_score INTEGER NOT NULL DEFAULT 100 CHECK (typeof(credit_score) = 'integer' AND credit_score BETWEEN 0 AND 150),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`;

const SESSIONS = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  rotated_to TEXT,
  user_agent TEXT
)`;

const PRODUCTS = `
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  condition TEXT NOT NULL CHECK (condition IN ('brand_new', 'like_new', 'good', 'fair')),
  price_cents INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents > 0),
  campus TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '其他',
  department TEXT NOT NULL DEFAULT '其他',
  stock INTEGER NOT NULL DEFAULT 1 CHECK (typeof(stock) = 'integer' AND stock >= 0),
  status TEXT NOT NULL DEFAULT 'pending_review'
    CHECK (status IN ('pending_review', 'on_sale', 'rejected', 'delisted')),
  fulfillment TEXT NOT NULL DEFAULT 'campus_pickup' CHECK (fulfillment = 'campus_pickup'),
  review_reason TEXT,
  reviewed_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
)`;

const PRODUCT_IMAGES = `
CREATE TABLE IF NOT EXISTS product_images (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes INTEGER NOT NULL CHECK (typeof(size_bytes) = 'integer' AND size_bytes BETWEEN 1 AND 5242880),
  width INTEGER,
  height INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
)`;

const CART_ITEMS = `
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 999),
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, product_id)
)`;

const ORDERS = `
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  buyer_id TEXT NOT NULL REFERENCES users(id),
  seller_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (status IN ('pending_payment', 'paid', 'pending_delivery', 'completed', 'after_sale', 'cancelled')),
  fulfillment TEXT NOT NULL DEFAULT 'campus_pickup' CHECK (fulfillment = 'campus_pickup'),
  items_total_cents INTEGER NOT NULL CHECK (typeof(items_total_cents) = 'integer' AND items_total_cents >= 0),
  total_cents INTEGER NOT NULL CHECK (typeof(total_cents) = 'integer' AND total_cents = items_total_cents),
  pickup_campus TEXT,
  item_count INTEGER NOT NULL CHECK (typeof(item_count) = 'integer' AND item_count >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT,
  delivery_started_at TEXT,
  completed_at TEXT,
  after_sale_at TEXT,
  cancelled_at TEXT
)`;

const ORDER_ITEMS = `
CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  seller_id TEXT NOT NULL REFERENCES users(id),
  title_snapshot TEXT NOT NULL,
  image_snapshot TEXT,
  unit_price_cents INTEGER NOT NULL CHECK (typeof(unit_price_cents) = 'integer' AND unit_price_cents >= 0),
  quantity INTEGER NOT NULL CHECK (typeof(quantity) = 'integer' AND quantity > 0),
  subtotal_cents INTEGER NOT NULL
    CHECK (typeof(subtotal_cents) = 'integer' AND subtotal_cents = unit_price_cents * quantity),
  campus_snapshot TEXT,
  created_at TEXT NOT NULL
)`;

const PAYMENTS = `
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  order_no TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'sandbox',
  provider_transaction_id TEXT,
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  callback_token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  paid_at TEXT
)`;

const PAYMENT_CALLBACKS = `
CREATE TABLE IF NOT EXISTS payment_callbacks (
  callback_token TEXT PRIMARY KEY,
  order_no TEXT NOT NULL,
  order_id TEXT REFERENCES orders(id),
  provider_transaction_id TEXT,
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed')),
  result TEXT NOT NULL CHECK (result IN ('applied', 'rejected')),
  reject_reason TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT
)`;

const REFUNDS = `
CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_no TEXT NOT NULL,
  requested_by TEXT NOT NULL REFERENCES users(id),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  order_amount_cents INTEGER NOT NULL CHECK (typeof(order_amount_cents) = 'integer' AND order_amount_cents > 0),
  shipped INTEGER NOT NULL DEFAULT 0 CHECK (typeof(shipped) = 'integer' AND shipped IN (0, 1)),
  fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(fee_cents) = 'integer' AND fee_cents >= 0),
  status TEXT NOT NULL
    CHECK (status IN ('pending', 'succeeded', 'failed', 'compensating', 'compensated')),
  reason TEXT,
  provider_refund_id TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
)`;

const REFUND_COMPENSATIONS = `
CREATE TABLE IF NOT EXISTS refund_compensations (
  id TEXT PRIMARY KEY,
  refund_id TEXT NOT NULL REFERENCES refunds(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  order_no TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents > 0),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'resolved', 'exhausted')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (typeof(attempts) = 'integer' AND attempts >= 0),
  last_error TEXT,
  next_retry_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT
)`;

const ORDER_MESSAGES = `
CREATE TABLE IF NOT EXISTS order_messages (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL REFERENCES users(id),
  sender_role TEXT NOT NULL CHECK (sender_role IN ('buyer', 'seller')),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL
)`;

const REVIEWS = `
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  reviewer_id TEXT NOT NULL REFERENCES users(id),
  reviewee_id TEXT NOT NULL REFERENCES users(id),
  reviewer_role TEXT NOT NULL CHECK (reviewer_role IN ('buyer', 'seller')),
  rating INTEGER NOT NULL CHECK (typeof(rating) = 'integer' AND rating BETWEEN 1 AND 5),
  comment TEXT,
  credit_delta INTEGER NOT NULL DEFAULT 0 CHECK (typeof(credit_delta) = 'integer' AND credit_delta BETWEEN -5 AND 5),
  created_at TEXT NOT NULL,
  UNIQUE (order_id, reviewer_id)
)`;

const COMPLAINTS = `
CREATE TABLE IF NOT EXISTS complaints (
  id TEXT PRIMARY KEY,
  complainant_id TEXT NOT NULL REFERENCES users(id),
  target_type TEXT NOT NULL CHECK (target_type IN ('product', 'seller')),
  target_product_id TEXT REFERENCES products(id),
  target_seller_id TEXT REFERENCES users(id),
  order_id TEXT REFERENCES orders(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'processing', 'escalated', 'resolved', 'rejected')),
  sla_due_at TEXT NOT NULL,
  escalated_at TEXT,
  handled_by TEXT REFERENCES users(id),
  resolution TEXT,
  resolved_at TEXT,
  handling_duration_ms INTEGER CHECK (handling_duration_ms IS NULL OR handling_duration_ms >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((target_type = 'product' AND target_product_id IS NOT NULL)
      OR (target_type = 'seller' AND target_seller_id IS NOT NULL))
)`;

const AUDIT_LOGS = `
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  object_type TEXT NOT NULL,
  object_id TEXT,
  order_no TEXT,
  before_state TEXT,
  after_state TEXT,
  reason TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
)`;


export const MIGRATION_V1_STATEMENTS = Object.freeze([
  USERS, SESSIONS, PRODUCTS, PRODUCT_IMAGES, CART_ITEMS, ORDERS, ORDER_ITEMS, PAYMENTS,
  PAYMENT_CALLBACKS, REFUNDS, REFUND_COMPENSATIONS, ORDER_MESSAGES, REVIEWS, COMPLAINTS, AUDIT_LOGS,
  ...INDEXES_AND_TRIGGERS,
]);

/** 迁移清单（每个版本在独立 BEGIN IMMEDIATE 事务中执行并写入 schema_migrations）。 */
export const MIGRATIONS = Object.freeze([
  Object.freeze({ version: 1, name: 'initial_schema', statements: MIGRATION_V1_STATEMENTS }),
]);

/** 契约要求的 15 张业务表（FTS5 虚表/影子表不计入）。 */
export const REQUIRED_TABLES = Object.freeze(Object.values(TABLES));

/** 契约强制要求的审计索引与触发器名称（供自检/测试断言）。 */
export const REQUIRED_AUDIT_INDEXES = Object.freeze([
  'idx_audit_logs_order_no', 'idx_audit_logs_action', 'idx_audit_logs_object',
]);
export const REQUIRED_AUDIT_TRIGGERS = Object.freeze(['audit_logs_no_update', 'audit_logs_no_delete']);

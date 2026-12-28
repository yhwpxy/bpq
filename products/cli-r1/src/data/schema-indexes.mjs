/**
 * migration v1 的索引、触发器与 FTS5 语句（由 schema.mjs 组装进 MIGRATIONS）。
 * 顺序即执行顺序：先建全部业务表，再建索引/虚表/触发器。
 */

/** 索引、触发器与 FTS5（顺序即执行顺序）。 */
export const INDEXES_AND_TRIGGERS = Object.freeze([
  /* users / sessions */
  `CREATE INDEX IF NOT EXISTS idx_users_role ON users(role)`,
  `CREATE INDEX IF NOT EXISTS idx_users_phone_hash ON users(phone_hash) WHERE phone_hash IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at)`,

  /* products：与 contracts.md §3 列出的 6 个复合索引一一对应 */
  `CREATE INDEX IF NOT EXISTS idx_products_status_published ON products(status, published_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_products_status_price_asc ON products(status, price_cents ASC, published_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_products_status_price_desc ON products(status, price_cents DESC, published_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_products_status_category ON products(status, category, published_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_products_status_department ON products(status, department, published_at DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_products_seller_created ON products(seller_id, created_at DESC)`,

  /* FTS5 trigram 外部内容虚表 + 同步触发器（标题/描述关键词检索） */
  `CREATE VIRTUAL TABLE IF NOT EXISTS products_fts USING fts5(title, description, content='products', content_rowid='rowid', tokenize='trigram')`,
  `CREATE TRIGGER IF NOT EXISTS products_fts_ai AFTER INSERT ON products BEGIN
     INSERT INTO products_fts(rowid, title, description) VALUES (new.rowid, new.title, new.description);
   END`,
  `CREATE TRIGGER IF NOT EXISTS products_fts_ad AFTER DELETE ON products BEGIN
     INSERT INTO products_fts(products_fts, rowid, title, description) VALUES ('delete', old.rowid, old.title, old.description);
   END`,
  `CREATE TRIGGER IF NOT EXISTS products_fts_au AFTER UPDATE OF title, description ON products BEGIN
     INSERT INTO products_fts(products_fts, rowid, title, description) VALUES ('delete', old.rowid, old.title, old.description);
     INSERT INTO products_fts(rowid, title, description) VALUES (new.rowid, new.title, new.description);
   END`,

  /* product_images / cart_items */
  `CREATE INDEX IF NOT EXISTS idx_product_images_product ON product_images(product_id, sort_order)`,
  `CREATE INDEX IF NOT EXISTS idx_cart_items_product ON cart_items(product_id)`,

  /* orders / order_items */
  `CREATE INDEX IF NOT EXISTS idx_orders_buyer_created ON orders(buyer_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_seller_created ON orders(seller_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_paid_at ON orders(paid_at)`,
  `CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id)`,
  `CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items(product_id)`,

  /* payments / payment_callbacks */
  `CREATE INDEX IF NOT EXISTS idx_payments_order_no ON payments(order_no)`,
  `CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_callbacks_order_no ON payment_callbacks(order_no)`,

  /* refunds / compensations：同一订单最多一笔进行中的退款（pending/compensating） */
  `CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id)`,
  `CREATE INDEX IF NOT EXISTS idx_refunds_order_no ON refunds(order_no)`,
  `CREATE INDEX IF NOT EXISTS idx_refunds_status ON refunds(status)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_refunds_active_order ON refunds(order_id) WHERE status IN ('pending', 'compensating')`,
  `CREATE INDEX IF NOT EXISTS idx_compensations_status_retry ON refund_compensations(status, next_retry_at)`,
  `CREATE INDEX IF NOT EXISTS idx_compensations_refund ON refund_compensations(refund_id)`,
  `CREATE INDEX IF NOT EXISTS idx_compensations_order_no ON refund_compensations(order_no)`,

  /* order_messages / reviews / complaints */
  `CREATE INDEX IF NOT EXISTS idx_order_messages_order ON order_messages(order_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_reviews_reviewee ON reviews(reviewee_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_complaints_status_sla ON complaints(status, sla_due_at)`,
  `CREATE INDEX IF NOT EXISTS idx_complaints_complainant ON complaints(complainant_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_complaints_resolved ON complaints(resolved_at)`,

  /* audit_logs：按订单号/动作/对象检索 + 只追加触发器 */
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_order_no ON audit_logs(order_no, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_object ON audit_logs(object_type, object_id)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC)`,
  `CREATE TRIGGER IF NOT EXISTS audit_logs_no_update BEFORE UPDATE ON audit_logs BEGIN
     SELECT RAISE(ABORT, 'audit_logs is append-only: UPDATE is not allowed');
   END`,
  `CREATE TRIGGER IF NOT EXISTS audit_logs_no_delete BEFORE DELETE ON audit_logs BEGIN
     SELECT RAISE(ABORT, 'audit_logs is append-only: DELETE is not allowed');
   END`,
  /* REPLACE/INSERT OR REPLACE 命中主键时会先删后插（默认不触发 DELETE 触发器），这里显式拒绝复用既有审计 id */
  `CREATE TRIGGER IF NOT EXISTS audit_logs_no_replace BEFORE INSERT ON audit_logs
   WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM audit_logs WHERE id = NEW.id) BEGIN
     SELECT RAISE(ABORT, 'audit_logs is append-only: REPLACE is not allowed');
   END`,
]);

# 数据模型与持久化模块（`src/data/**`，P2.T10）

面向 **NFR-02（金额整数分）/ NFR-03（SQLite 写事务与并发）/ NFR-07（核心状态持久化、幂等迁移、重启恢复）** 的完整持久化层。
仅依赖 Node.js 24 内置模块（`node:sqlite`、`node:crypto`、`node:fs`、`node:path`）与 `src/shared/**`，不引入任何 npm 依赖。

- 唯一事实源是 `DB_PATH` 指向的 SQLite 文件（WAL）；本模块不持有任何业务状态缓存/Map/数组。
- 所有写操作都可以在 `withWriteTransaction(db, fn)` 中原子提交；下单、取消、支付回调、退款、补偿重试、评价、投诉升级/处理还提供了开箱即用的原子操作。
- 金额一律整数分：`*_cents` 列全部声明 `INTEGER` 并带 `typeof(col) = 'integer'` CHECK；运算只用 `src/shared/money.mjs`（`mulCents/addCents/quoteRefund`）。
- 测试必须使用临时 `DB_PATH`（如 `fs.mkdtempSync(path.join(os.tmpdir(), 'campus-'))`）；禁止写仓库 `data/`。

## 文件清单

| 文件 | 职责 |
| --- | --- |
| `index.mjs` | 统一出口：连接/迁移/事务/PII/映射 + 12 个领域命名空间 + 高频顶层函数 + 默认聚合导出 |
| `schema.mjs` / `schema-indexes.mjs` | migration v1：15 张业务表 + 索引 + FTS5 trigram + 触发器（全部 `IF NOT EXISTS`，可重复执行） |
| `migrate.mjs` | `migrate(db)`、`getSchemaVersion(db)`、`listAppliedMigrations`、`listTables`、`findMissingTables`、`verifySchema` |
| `connection.mjs` | `openDatabase(config)`、`closeDatabase(db)`、`withDatabase`、`checkReady(db)`、`resolveDbPath`、元信息查询 |
| `tx.mjs` | `withWriteTransaction(db, fn)`、`withBusyRetry(fn, opts)`、`inTransaction`、`isBusyError`、`isConstraintError` |
| `crypto.mjs` | `createPiiCipher(config)`：AES-256-GCM `v1:` 密文、HKDF 派生、确定性 HMAC 学号/手机号哈希、掩码 |
| `sql.mjs` | 参数归一化（`undefined → NULL`、`boolean → 0/1`）与 `run/get/all/pluck` 小工具 |
| `mappers.mjs` | snake_case 行 → camelCase API 视图（订单/商品/支付/退款/补偿/评价/消息/投诉/审计/公开用户） |
| `users.mjs` / `sessions.mjs` | 账号（学号/手机号只存密文+哈希+掩码）、会话（只存 token 的 sha256，可撤销/轮换） |
| `products.mjs` / `search.mjs` | 商品发布（含图片元数据、`product.submitted` 审计）、审核/下架、库存条件扣减/回补、FTS5+复合索引搜索 |
| `cart.mjs` | 购物车绝对数量 upsert（主键 `(user_id, product_id)`）、列表（整数分小计/合计）、移除/清空 |
| `orders.mjs` | 订单/明细仓储与查询、`applyOrderAction`（状态机动作 + 取消回补库存 + 审计，同一事务） |
| `checkout.mjs` | `createOrders`：按卖家拆单的事务下单（条件扣减库存、整单回滚、写 payments、清购物车、审计） |
| `payments.mjs` | `applyPaymentCallback`（幂等入账/拒绝行/失败回调/重复回调）、`payOrderSandbox`（沙箱支付走同一处理函数） |
| `refunds.mjs` | `createRefund`（open_after_sale → 试算 → 成功/沙箱失败补偿队列）、`retryCompensation`（管理员重试） |
| `reviews.mjs` / `messages.mjs` / `complaints.mjs` | 评价与信用分、订单消息（参与者校验）、投诉工单（SLA 升级/处理） |
| `audit.mjs` | `writeAudit`（只 INSERT）、`listAuditLogs`（倒序，`orderNo` 精确匹配走索引，默认 50/最大 200） |

## 快速开始

```js
import { loadConfig } from '../shared/index.mjs';
import {
  openDatabase, closeDatabase, withWriteTransaction, createPiiCipher, checkReady,
  users, sessions, products, cart, createOrders, applyOrderAction,
  applyPaymentCallback, payOrderSandbox, createRefund, retryCompensation, searchProducts, audit,
} from '../data/index.mjs';

const config = loadConfig(process.env);        // 尊重 DB_PATH / PII_ENCRYPTION_KEY / PAYMENT_WEBHOOK_SECRET ...
const db = openDatabase(config);               // 建目录 → PRAGMA(WAL, foreign_keys=ON, busy_timeout=5000) → 幂等迁移 → 校验 15 表
const cipher = createPiiCipher(config);        // 与 src/auth/pii.mjs 密文/哈希格式字节级兼容

const ready = checkReady(db);                  // { ok, status:'ready'|'not_ready', db:'ok'|'error', migrations }
// ... 挂载路由 / 启动 HTTP ...
closeDatabase(db);                             // 尽力 WAL checkpoint 后关闭；可重复调用
```

`openDatabase` 入参可以是 `loadConfig()` 结果、`DB_PATH` 路径字符串、`{ dbPath }` 或 `process.env`（含 `DB_PATH`）；未传时使用 `loadConfig(process.env).dbPath`。

## 导出速查

### 连接 / 迁移 / 事务

| 接口 | 说明 |
| --- | --- |
| `openDatabase(config?, { pragmas? })` | 打开 `DatabaseSync`，执行 `busy_timeout=5000`、`journal_mode=WAL`、`foreign_keys=ON`、`synchronous=NORMAL` + 幂等迁移；失败抛 `AppError(DB_NOT_READY)` |
| `closeDatabase(db)` | 幂等关闭；关闭前尝试 `PRAGMA wal_checkpoint(TRUNCATE)` |
| `getSchemaVersion(db)` | 已应用最高迁移版本（空库 0）；`checkReady(db)` 供 `/readyz` |
| `migrate(db)` | 幂等迁移；每个版本在独立 `BEGIN IMMEDIATE` 内执行并在事务内二次确认，支持多进程同时首次启动；若外部模块已占用 version 1 但表不完整，会用幂等 DDL 补齐 15 表且不新增迁移行 |
| `withWriteTransaction(db, fn, opts?)` | `BEGIN IMMEDIATE` → 同步 `fn(db)` → `COMMIT`；抛错 `ROLLBACK` 后原样抛出；嵌套调用自动降级为 `SAVEPOINT`；仅对 `SQLITE_BUSY/LOCKED` 有限退避重试（默认 6 次），耗尽抛 `AppError(DB_BUSY)`（503）；回调返回 Promise 会抛错并回滚 |
| `withBusyRetry(fn, opts?)` | 对任意可能遇 BUSY 的操作做有限重试；`inTransaction(db)` 判断当前是否在事务内 |

### 典型业务调用（返回值均带日志所需字段）

```js
// 1) 登录（auth 服务可直接用 users/sessions，也可用自带 repo —— PII 格式已对齐）
const created = sessions.createSession(db, { userId: user.id, ttlMs: config.sessionTtlMs, userAgent });
// → { session, token, tokenHash, expiresAt }；sessions 表只保存 tokenHash

// 2) 商品发布 + 审核（写 product.submitted / product.approved 审计）
const product = products.createProduct(db, { title, description, condition:'九成新', price:'25.50', campus:'东校区', stock:5 }, images, { sellerId });
products.reviewProduct(db, { productId: product.id, action: 'approve', adminId, reason }); // approve|reject|delist

// 3) 购物车
cart.upsertItem(db, { userId, productId, quantity });   // → { items, totalCents, count }
cart.list(db, userId); cart.removeItem(db, userId, productId); cart.clear(db, userId);

// 4) 下单（购物车或显式 items；按卖家拆单；单事务）
const placed = createOrders(db, { buyerId, items: [{ productId, quantity: 2 }], fulfillment: 'campus_pickup', requestId, ip });
// → { orders:[订单视图], orderIds, order: 唯一订单|null, totalCents }
// 订单视图字段：id, orderNo, buyerId, sellerId, status, statusLabel, fulfillment, pickupCampus,
//   items:[{productId,title,imageUrl,unitPriceCents,quantity,subtotalCents}], itemCount, itemsTotalCents, totalCents,
//   createdAt, updatedAt, paidAt, deliveryStartedAt, completedAt, afterSaleAt, cancelledAt, actions
// 库存不足：抛 AppError(ORDER_INSUFFICIENT_STOCK, { details:{ shortages:[{productId,requested,available}] } })，整单回滚

// 5) 订单动作（HTTP 仅 cancel/start_delivery/confirm_receipt/open_after_sale/close_after_sale）
const done = applyOrderAction(db, { orderId, action: 'cancel', actorId: buyerId, actorRole: 'buyer', reason, ip });
// → { order, orderId, orderNo, action, from, to, actorId, actorRole, auditAction:'order.cancelled'|'order.status_changed', auditId, items }
// 非参与者/越权抛 AppError(FORBIDDEN,{details:{audit:true,requiredPermission}})；非法迁移抛 ORDER_INVALID_TRANSITION

// 6) 支付回调（验签与 normalizeCallbackPayload 之后调用）
const outcome = applyPaymentCallback(db, normalized, { ip });
// outcome.result: 'applied' | 'duplicate' | 'rejected'
//  applied + succeeded → { result:'applied', duplicate:false, status:'paid', from:'pending_payment', to:'paid', orderNo,
//                          providerTransactionId, amountCents, firstSeenAt, callback, payment, order, ... }
//  applied + failed    → { result:'applied', status:'failed', callbackStatus:'failed', order仍 pending_payment, ... }
//  duplicate           → { result:'duplicate', duplicate:true, orderNo, firstSeenAt, status, callbackResult, callback, order }（不写库）
//  rejected            → 已提交 rejected 幂等行；调用方应抛 new AppError(outcome.code, { details: outcome.details })
//                        code ∈ PAYMENT_AMOUNT_MISMATCH | PAYMENT_ORDER_MISMATCH

// 7) 沙箱支付（POST /api/orders/:id/pay）：构造已签名回调并走 applyPaymentCallback
const paid = payOrderSandbox(db, { orderId, buyerId, secret: config.paymentWebhookSecret, ip });
// → 同 applied 成功结果；非待付款抛 ORDER_ALREADY_PAID / ORDER_NOT_PAYABLE；非买家抛 FORBIDDEN

// 8) 退款（买家）与补偿重试（管理员）
const refund = createRefund(db, { orderId, requestedBy: buyerId, reason, simulateFailure, ip });
// 成功 → { status:'succeeded', refund, compensation:null, order(status=cancelled), quote:{...}, originalStatus, shipped,
//           events:{ requested:{orderId,orderNo,refundableCents,shipped,feeCents}, succeeded:{refundId,orderId,orderNo,amountCents,from:'after_sale',to:'cancelled'}, failed:null } }
// 沙箱失败 → { status:'compensating', refund(status=compensating), compensation:{id,status:'queued',...}, order(status=after_sale),
//              events:{ requested, succeeded:null, failed:{refundId,compensationId,orderId,orderNo,amountCents,reason,code} } }
const retried = retryCompensation(db, { compensationId, adminId, ip });
// → { compensation(status=resolved, attempts+1), refund(status=compensated), order(status=cancelled), events:{refundId,compensationId,orderId,orderNo,amountCents,from,to} }

// 9) 评价 / 消息 / 投诉
reviews.createReview(db, { orderId, reviewerId, rating, comment }); // → { review, creditDelta, revieweeCreditScore }
messages.createMessage(db, { orderId, senderId, body });
complaints.createComplaint(db, { complainantId, targetType:'product'|'seller', productId|sellerId, orderId?, reason, slaMs });
complaints.escalateOverdueComplaints(db, { now });   // → [{ complaint, previousStatus, slaDueAt, escalatedAt, orderNo }]
complaints.resolveComplaint(db, { complaintId, adminId, resolution, status:'resolved'|'rejected' });

// 10) 搜索（keyword ≥3 字符走 FTS5 trigram，1-2 字符走参数化 LIKE；全部参数绑定）
searchProducts(db, { keyword, category, department, minPrice, maxPrice, sort:'newest'|'price_asc'|'price_desc', page, pageSize });
// → { items:[契约商品对象], page, pageSize, total, totalPages, sort }

// 11) 审计
audit.writeAudit(db, { actorId, actorRole, action, objectType, objectId, orderNo, beforeState, afterState, reason, ip, createdAt });
audit.listAuditLogs(db, { orderNo, action, limit });   // 倒序；默认 50 / 最大 200；beforeState/afterState 为 JSON 文本
```

> 日志（NFR-06）：本模块不直接写日志；调用方在事务成功返回后，用返回值中的 `orderNo/orderId/from/to/amountCents/...` 输出 `order.created`、`payment.callback.*`、`refund.*` 等事件，天然满足“提交成功后才输出结果事件”。

## 数据模型与关键约束

- 15 张业务表与 `src/shared/constants.mjs` 的 `TABLES` 完全一致；另有 `schema_migrations`、FTS5 虚表 `products_fts` 及其影子表。
- 关键唯一约束：`users.student_id_hash`、`sessions.token_hash`、`orders.order_no`、`payments.order_id`、`payments.callback_token`、`payment_callbacks.callback_token`（PK）、`cart_items(user_id, product_id)`（PK）、`reviews(order_id, reviewer_id)`、部分唯一索引 `idx_refunds_active_order`（同一订单仅一笔 `pending/compensating` 退款）。
- 金额/库存不变量：所有 `*_cents` 列为 `INTEGER` + `typeof(...)='integer'`；`orders.total_cents = items_total_cents`；`order_items.subtotal_cents = unit_price_cents * quantity`；`products.stock >= 0`；`credit_score BETWEEN 0 AND 150`；`product_images.size_bytes BETWEEN 1 AND 5242880`。
- 商品索引：`(status, published_at DESC, id DESC)`、`(status, price_cents ASC/DESC, published_at DESC)`、`(status, category, ...)`、`(status, department, ...)`、`(seller_id, created_at DESC)`；`products_fts`（trigram，触发器自动同步 INSERT/UPDATE/DELETE）。
- 审计只追加：`audit_logs` 上 `audit_logs_no_update` / `audit_logs_no_delete` / `audit_logs_no_replace` 触发器 `RAISE(ABORT, …)`（含拒绝 `INSERT OR REPLACE` 复用既有 id）；索引 `(order_no, created_at)`、`(action, created_at)`、`(object_type, object_id)`、`(created_at DESC)`。`migrate` 启动时会用幂等 DDL 补齐缺失的审计索引/触发器；`checkReady` 同时校验 15 张业务表齐全。
- PII：`users` 只存 `student_id_enc/phone_enc`（`v1:` AES-256-GCM 密文）、`student_id_hash/phone_hash`（确定性 HMAC-SHA256）、`student_id_masked/phone_masked`；明文绝不入库。密文/哈希与 `src/auth/pii.mjs` 字节级兼容，解密还兼容另一种 scoped-AAD 派生格式。

## 集成与测试注意事项

- `node:sqlite` 绑定参数不接受 `undefined` 与 `boolean`；本模块内部（`sql.mjs`）已归一化。若业务模块直接写 SQL，请使用 `null` / `0|1`，或复用 `sqlParam`。
- 复合写流程请放进 `withWriteTransaction(db, tx => ...)`；单表写方法（`users.createUser`、`cart.upsertItem`、`applyOrderAction` 等）自身已带事务。
- 多进程/多连接共用同一 `DB_PATH`：依赖 `BEGIN IMMEDIATE` + `busy_timeout` + 条件更新 + 唯一约束；不使用任何进程级全局锁。
- 并发验证结果（开发期在临时 DB 上实测）：6 进程同时首次迁移全部成功且仅 1 条迁移行；20 进程抢 5 件库存恰好 5 成功/15 `ORDER_INSUFFICIENT_STOCK`、库存 0；同一 `callbackToken` 10 进程并发回调恰好 1 `applied` + 9 `duplicate`、幂等表 1 行；6 进程并发退款同一订单仅 1 笔成功。
- 性能实测（10,000 在售商品）：FTS 关键词搜索 p95 ≈ 2–3 ms，组合筛选+排序分页 p95 ≈ 2–3 ms；`EXPLAIN QUERY PLAN` 命中 `idx_products_status_price_asc`、`products_fts`、`idx_audit_logs_order_no`。
- 验收用例位于 `test/`（由编排器/其他切片维护），本模块的交付范围为 `src/data/**`。

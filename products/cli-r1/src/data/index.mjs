/**
 * 数据模型与持久化模块统一出口（NFR-02 / NFR-03 / NFR-07）。
 *
 * 典型用法：
 *   import { openDatabase, closeDatabase, withWriteTransaction, createPiiCipher, users, orders } from '../data/index.mjs';
 *   const config = loadConfig(process.env);          // 尊重 DB_PATH
 *   const db = openDatabase(config);                 // PRAGMA + 幂等迁移
 *   const cipher = createPiiCipher(config);
 *   // 领域服务：写操作放进 withWriteTransaction(db, tx => ...)，或直接调用下方内置的原子事务操作。
 */
import * as schema from './schema.mjs';
import * as migrateModule from './migrate.mjs';
import * as connection from './connection.mjs';
import * as tx from './tx.mjs';
import * as crypto from './crypto.mjs';
import * as mappers from './mappers.mjs';
import users from './users.mjs';
import sessions from './sessions.mjs';
import products from './products.mjs';
import search from './search.mjs';
import cart from './cart.mjs';
import orders from './orders.mjs';
import checkout from './checkout.mjs';
import payments from './payments.mjs';
import refunds from './refunds.mjs';
import reviews from './reviews.mjs';
import complaints from './complaints.mjs';
import messages from './messages.mjs';
import audit from './audit.mjs';

/* 迁移与 schema */
export { SCHEMA_VERSION, MIGRATIONS, REQUIRED_TABLES, REQUIRED_AUDIT_INDEXES, REQUIRED_AUDIT_TRIGGERS } from './schema.mjs';
export {
  migrate, applyMigrations, runMigrations, getSchemaVersion, listAppliedMigrations, listTables,
  findMissingTables, verifySchema,
} from './migrate.mjs';

/* 连接生命周期 */
export {
  openDatabase, closeDatabase, withDatabase, resolveDbPath, checkReady, getDatabaseMeta, getDatabasePath,
} from './connection.mjs';

/* 事务 */
export {
  withWriteTransaction, transaction, withBusyRetry, withRead, inTransaction, isBusyError, isConstraintError, sleepSync,
} from './tx.mjs';

/* PII 加密与哈希 */
export {
  PII_CIPHER_PREFIX, PII_CIPHER_VERSION, createPiiCipher, resolvePiiKeyMaterial, isEncryptedPii,
  encryptPii, decryptPii, hashStudentId, hashPhone,
} from './crypto.mjs';

/* 行 → 视图映射 */
export {
  toBool, userRowToPublic, imageRowToView, productRowToView, orderItemRowToView, orderRowToView,
  paymentRowToView, refundRowToView, compensationRowToView, reviewRowToView, messageRowToView,
  complaintRowToView, auditRowToView,
} from './mappers.mjs';

/* 高频顶层函数（与命名空间导出等价） */
export { writeAudit, listAuditLogs, countAuditLogs, AUDIT_DEFAULT_LIMIT, AUDIT_MAX_LIMIT } from './audit.mjs';
export { createOrders } from './checkout.mjs';
export { applyOrderAction } from './orders.mjs';
export { applyPaymentCallback, payOrderSandbox } from './payments.mjs';
export { createRefund, retryCompensation } from './refunds.mjs';
export { createReview } from './reviews.mjs';
export { createComplaint, resolveComplaint, escalateOverdueComplaints } from './complaints.mjs';
export { createMessage } from './messages.mjs';
export { createProduct, reviewProduct } from './products.mjs';
export { searchProducts } from './search.mjs';

/* 领域命名空间 */
export {
  schema, migrateModule, connection, tx, crypto, mappers,
  users, sessions, products, search, cart, orders, checkout, payments, refunds, reviews, complaints, messages, audit,
};

/** 默认导出：聚合全部命名空间与顶层函数，便于 `import data from '../data/index.mjs'`。 */
const data = Object.freeze({
  ...schema,
  ...connection,
  migrate: migrateModule.migrate,
  getSchemaVersion: migrateModule.getSchemaVersion,
  listAppliedMigrations: migrateModule.listAppliedMigrations,
  listTables: migrateModule.listTables,
  findMissingTables: migrateModule.findMissingTables,
  verifySchema: migrateModule.verifySchema,
  ...tx,
  ...crypto,
  ...mappers,
  writeAudit: audit.writeAudit,
  listAuditLogs: audit.listAuditLogs,
  countAuditLogs: audit.countAuditLogs,
  createOrders: checkout.createOrders,
  applyOrderAction: orders.applyOrderAction,
  applyPaymentCallback: payments.applyPaymentCallback,
  payOrderSandbox: payments.payOrderSandbox,
  createRefund: refunds.createRefund,
  retryCompensation: refunds.retryCompensation,
  createReview: reviews.createReview,
  createComplaint: complaints.createComplaint,
  resolveComplaint: complaints.resolveComplaint,
  escalateOverdueComplaints: complaints.escalateOverdueComplaints,
  createMessage: messages.createMessage,
  createProduct: products.createProduct,
  reviewProduct: products.reviewProduct,
  searchProducts: search.searchProducts,
  users,
  sessions,
  products,
  search,
  cart,
  orders,
  checkout,
  payments,
  refunds,
  reviews,
  complaints,
  messages,
  audit,
});

export default data;

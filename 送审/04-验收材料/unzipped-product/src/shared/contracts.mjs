// src/shared/contracts.mjs
// P1.T1 锁定接口契约：声明下游切片必须实现并遵守的模块边界与函数签名。
// 本文件是接口“契约”而非实现，供并行切片对齐，避免合并冲突。
// P2.T13 追加：统一错误码（error-code.mjs）、请求校验（validate.mjs）、
//   响应封装（response.mjs）与关键路径结构化日志（logging.mjs）。

/**
 * 各切片共享的公共接口（已在本切片实现）：
 * - openDb(dbPath) / migrate(db) / withTransaction(db, fn)  -> src/shared/db.mjs
 * - MIGRATIONS / SCHEMA_VERSION                              -> src/shared/schema.mjs
 * - 订单状态机常量与迁移表 ORDER_STATUS / ORDER_TRANSITIONS  -> src/shared/constants.mjs
 * - 金额整数工具 yuanToCents / addCents / sumCents ...       -> src/shared/money.mjs
 * - 敏感字段加密 encryptField / decryptField / hashField      -> src/shared/crypto.mjs
 * - 会话令牌签发 signToken / verifyToken                     -> src/shared/crypto.mjs
 * - 错误类型 AppError / forbidden / invalidTransition ...     -> src/shared/errors.mjs
 * - 追加审计 appendAudit / listAuditByOrder / structuredLog   -> src/shared/audit.mjs
 * - 统一数字错误码 ErrorCode / DomainError                    -> src/shared/error-code.mjs
 * - 请求校验 requireString / requireIntegerCents ...          -> src/shared/validate.mjs
 * - 响应封装 ok / fail / sendJson                             -> src/shared/response.mjs
 * - 关键路径结构化日志 StructuredLogger / LOG_EVENT           -> src/shared/logging.mjs
 */

/** 下游领域切片必须实现的 HTTP 服务路由契约（src/web/server.mjs 已规划）。 */
export const HTTP_ROUTES = Object.freeze({
  HEALTHZ: 'GET /healthz',
  READYZ: 'GET /readyz',
  HOME: 'GET /',
  PRODUCTS: 'GET /products',
  PRODUCT_DETAIL: 'GET /products/:id',
  CART: 'GET /cart',
  ORDERS: 'GET /orders',
  PROFILE: 'GET /profile',
});

/** 浏览器搜索表单契约（FR-15）：关键词输入字段名必须为 keyword。 */
export const SEARCH_FORM_FIELD = 'keyword';

/** 个人中心登录表单契约（FR-15）：字段名固定为 studentId / name。 */
export const LOGIN_FORM_FIELDS = Object.freeze({
  STUDENT_ID: 'studentId',
  NAME: 'name',
});

/**
 * 下游切片应实现的领域模块函数签名（接口契约，非运行时强校验）：
 * auth:    loginByStudentId(db, {studentId, name}) -> {account, token}
 *          getAccountByToken(db, token) -> account|null
 * catalog: createProduct(db, {sellerId, ...}) -> product
 *          searchProducts(db, {keyword, category, dept, minCents, maxCents, sort}) -> products[]
 * order:   placeOrder(db, {buyerId, items}) -> order
 *          cancelOrder / payCallback / refundOrder
 * admin:   reviewProduct / offShelfProduct / opsDashboard
 * review:  createReview / createComplaint / escalateComplaint
 */
export const DOMAIN_INTERFACES = Object.freeze({
  AUTH_LOGIN: 'loginByStudentId',
  AUTH_GET: 'getAccountByToken',
  CATALOG_CREATE: 'createProduct',
  CATALOG_SEARCH: 'searchProducts',
  ORDER_PLACE: 'placeOrder',
  ORDER_CANCEL: 'cancelOrder',
  ORDER_PAY_CALLBACK: 'payCallback',
  ORDER_REFUND: 'refundOrder',
  ADMIN_REVIEW: 'reviewProduct',
  ADMIN_OFFSHELF: 'offShelfProduct',
  ADMIN_DASHBOARD: 'opsDashboard',
  REVIEW_CREATE: 'createReview',
  REVIEW_COMPLAINT: 'createComplaint',
});

/**
 * 运行时契约自检：确保共享模块导出齐全、常量不漂移。
 * 供下游或本切片测试调用，返回 { ok, problems }。
 */
export function assertSharedContract(mods) {
  const problems = [];
  const need = {
    constants: ['ORDER_STATUS', 'ORDER_TRANSITIONS', 'ERROR_CODES'],
    money: ['yuanToCents', 'addCents', 'sumCents', 'formatCents'],
    crypto: ['encryptField', 'decryptField', 'hashField', 'signToken', 'verifyToken'],
    db: ['openDb', 'migrate', 'withTransaction'],
    schema: ['SCHEMA_VERSION', 'MIGRATIONS'],
    errors: ['AppError', 'forbidden', 'invalidTransition', 'outOfStock'],
    audit: ['appendAudit', 'listAuditByOrder', 'structuredLog'],
    errorCode: ['ErrorCode', 'DomainError', 'ErrorMessage', 'HttpStatusForErrorCode'],
    validate: ['requireString', 'requireIntegerCents', 'validatePriceRange', 'validateStudentId'],
    response: ['ok', 'fail', 'sendJson', 'toHttpResponse'],
    logging: ['StructuredLogger', 'logger', 'LOG_EVENT'],
  };
  for (const [mod, exports] of Object.entries(need)) {
    const m = mods[mod];
    if (!m) {
      problems.push(`缺少共享模块 ${mod}`);
      continue;
    }
    for (const name of exports) {
      if (typeof m[name] === 'undefined') problems.push(`${mod}.${name} 缺失`);
    }
  }
  return { ok: problems.length === 0, problems };
}

// src/index.ts
// P2.STD — 标准集成与文档
// 统一运行时入口：连接跨模块接口，完成运行时集成。
//
// 职责边界（工程宪法「执行者文件范围互不重叠」）：
//   - 本文件只负责「装配 + 接线 + 幂等迁移 + 健康/就绪探针」，不重复实现任何领域能力。
//   - 领域能力以独立模块交付：认证/商品/购物车订单/支付退款/评价投诉/运营治理，
//     分别由 src/{auth,catalog,cart,order,payment,review,admin}/** 提供。
//   - 数据层统一门面由 src/data/index.mjs 的 createDataLayer(db) 提供（单一事实来源）。
//
// 统一术语表（严格命名契约）：
//   EnrollmentTicket（选课凭证）/ JournalEntry（复式记账分录）/
//   ReworkLoop（有界返工回滚环）/ TwinGraph（孪生图）。
// 本切片术语：StockPreoccupy（库存预占）/ OrderStateMachine（订单状态机）。

import { openDb, migrate, withTransaction } from './shared/db.mjs';
import { createDataLayer } from './data/index.mjs';
import {
  DOMAIN_INTERFACES,
  HTTP_ROUTES,
  SEARCH_FORM_FIELD,
  LOGIN_FORM_FIELDS,
} from './shared/contracts.mjs';
import { AuthService } from './auth/p2-t1-impl.mjs';
import { createPaymentLayer } from './payment/index.mjs';
import { createReviewLayer } from './review/index.mjs';
import { createCartOrderModule } from './cart/index.mjs';
import { AdminService } from './admin/p2-t9-impl.mjs';

// ---------------------------------------------------------------------------
// 类型声明（TypeScript 仅用于文档化，运行时被 Node 24 类型剥离，不产生开销）
// ---------------------------------------------------------------------------
export interface AppOptions {
  dbPath?: string;
  config?: Record<string, unknown>;
}

export interface HealthReport {
  ok: boolean;
  status: string;
  uptimeMs: number;
}

export interface ReadyReport {
  ready: boolean;
  modules: string[];
  dbOpen: boolean;
  schemaVersion: number | null;
}

export interface MarketplaceApp {
  db: ReturnType<typeof openDb>;
  data: ReturnType<typeof createDataLayer>;
  auth: AuthService;
  payment: ReturnType<typeof createPaymentLayer>;
  review: ReturnType<typeof createReviewLayer>;
  cartOrder: ReturnType<typeof createCartOrderModule>;
  admin: AdminService;
  health: () => HealthReport;
  ready: () => ReadyReport;
  close: () => void;
}

// ---------------------------------------------------------------------------
// 运行时装配：打开真实 SQLite（尊重 DB_PATH）→ 幂等迁移 → 接线各领域层。
// 服务重启后，账号/会话/商品/库存/购物车/订单/支付幂等/评价投诉/审计全部
// 从同一 SQLite 文件恢复（NFR-07）。
// ---------------------------------------------------------------------------
export function createApp(options: AppOptions = {}): MarketplaceApp {
  const dbPath = options.dbPath ?? process.env.DB_PATH ?? ':memory:';
  const startedAt = Date.now();

  // openDb 内部已执行 PRAGMA（WAL / foreign_keys / busy_timeout）与幂等迁移。
  const db = openDb(dbPath);

  // 数据层门面：聚合账号/商品/购物车订单/支付退款/评价投诉/运营治理全部仓库方法。
  const data = createDataLayer(db);

  // 领域服务层：复用同一连接，不重复建表（各层迁移均幂等）。
  const auth = new AuthService({ db });
  const payment = createPaymentLayer(db);
  const review = createReviewLayer(db);
  const admin = new AdminService({ db });
  // 购物车/订单模块（cart-order）：绑定同一连接，与 data 层语义一致。
  const cartOrder = createCartOrderModule(db);

  function schemaVersion(): number | null {
    try {
      const row = db.prepare('SELECT version FROM schema_version LIMIT 1').get() as
        | { version: number }
        | undefined;
      return row ? Number(row.version) : null;
    } catch {
      return null;
    }
  }

  function health(): HealthReport {
    let dbOpen = false;
    try {
      db.prepare('SELECT 1').get();
      dbOpen = true;
    } catch {
      dbOpen = false;
    }
    return {
      ok: dbOpen,
      status: dbOpen ? 'ok' : 'degraded',
      uptimeMs: Date.now() - startedAt,
    };
  }

  function ready(): ReadyReport {
    const loaded: string[] = [];
    if (auth && typeof auth.loginByStudentId === 'function') loaded.push('auth');
    if (data && typeof data.searchProducts === 'function') loaded.push('catalog');
    if (data && typeof data.placeOrder === 'function') loaded.push('cart-order');
    if (payment && typeof payment.payCallback === 'function') loaded.push('payment');
    if (review && typeof review.createReview === 'function') loaded.push('review');
    if (admin && typeof admin.dashboard === 'function') loaded.push('admin');
    const dbOpen = health().ok;
    return {
      ready: dbOpen && loaded.length >= 4,
      modules: loaded,
      dbOpen,
      schemaVersion: schemaVersion(),
    };
  }

  function close(): void {
    try {
      db.close();
    } catch {
      // 忽略重复关闭
    }
  }

  return {
    db,
    data,
    auth,
    payment,
    review,
    cartOrder,
    admin,
    health,
    ready,
    close,
  };
}

// ---------------------------------------------------------------------------
// 契约自检（TwinGraph）：运行时验证领域接口跨模块接线齐全、不漂移。
// 供集成测试或启动门禁（P3.GATE）调用，失败即阻断（验证失败即阻断）。
// ---------------------------------------------------------------------------
export function verifyIntegration(app: MarketplaceApp): { ok: boolean; problems: string[] } {
  const problems: string[] = [];

  const checks: Array<[string, unknown]> = [
    // 认证：学号绑定登录与令牌校验（FR-01）
    ['AUTH_LOGIN', app.auth?.loginByStudentId],
    ['AUTH_GET', app.auth?.getAccountByToken],
    ['AUTH_VERIFY', app.auth?.verify],
    ['AUTH_REFRESH', app.auth?.refresh],
    // 商品目录：搜索筛选（FR-03）
    ['CATALOG_SEARCH', app.data?.searchProducts],
    ['CATALOG_GET', app.data?.getProduct],
    ['CATALOG_CREATE', app.data?.createProduct],
    // 购物车/订单：原子预占库存（FR-04）
    ['ORDER_PLACE', app.data?.placeOrder],
    ['ORDER_CANCEL', app.data?.cancelOrder],
    ['ORDER_TRANSITION', app.data?.transitionOrder],
    ['CART_ADD', app.data?.addToCart],
    ['CART_GET', app.data?.getCart],
    // 支付/退款：幂等回调与退款（FR-06 / FR-07）
    ['ORDER_PAY_CALLBACK', app.data?.payCallback],
    ['PAY_SIGN', app.data?.computePaymentSignature],
    ['ORDER_REFUND', app.data?.refundOrder],
    ['REFUND_RETRY', app.data?.retryRefund],
    // 评价/投诉（FR-09 / FR-10）
    ['REVIEW_CREATE', app.data?.createReview],
    ['COMPLAINT_CREATE', app.data?.createComplaint],
    // 运营治理（FR-11 / FR-12）
    ['ADMIN_REVIEW', app.data?.reviewProduct],
    ['ADMIN_OFFSHELF', app.data?.offShelfProduct],
    ['ADMIN_DASHBOARD', app.data?.opsDashboard],
    ['ADMIN_DAILY', app.data?.dailyReport],
  ];

  for (const [name, fn] of checks) {
    if (typeof fn !== 'function') problems.push(`领域接口缺失：${name}`);
  }

  // 契约常量不可漂移（浏览器搜索/登录字段名契约）
  if (SEARCH_FORM_FIELD !== 'keyword') problems.push('搜索字段名契约漂移：应为 keyword');
  if (LOGIN_FORM_FIELDS.STUDENT_ID !== 'studentId' || LOGIN_FORM_FIELDS.NAME !== 'name') {
    problems.push('登录表单字段名契约漂移：应为 studentId / name');
  }
  if (HTTP_ROUTES.PRODUCTS !== 'GET /products' || HTTP_ROUTES.PROFILE !== 'GET /profile') {
    problems.push('HTTP 路由契约漂移');
  }

  return { ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------------------
// 契约常量再导出（供运行时入口与测试对齐，避免字段名漂移）
// ---------------------------------------------------------------------------
export {
  DOMAIN_INTERFACES,
  HTTP_ROUTES,
  SEARCH_FORM_FIELD,
  LOGIN_FORM_FIELDS,
  openDb,
  migrate,
  withTransaction,
  createDataLayer,
};

export default createApp;

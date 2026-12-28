// src/search/p2-t3-impl.mjs
// P2.T3 — 搜索与筛选引擎（FR-03 / NFR-01）。
//
// 领域术语契约：本模块仅使用规范领域术语（EnrollmentTicket / JournalEntry /
// ReworkLoop / TwinGraph 见工程宪法），不引入禁用别名（loose booking /
// float balance / infinite retry / ad-hoc flowchart）。
//
// 组合筛选（关键词 / 分类 / 院系 / 价格区间）与排序（发布时间 / 价格）全部通过
// SQLite 参数化查询 + 索引执行，禁止进程内数组过滤或硬编码样例。
// 金额一律整数分（price_cents），禁止浮点参与金额运算（NFR-02）。
//
// 依赖的搜索索引（src/shared/schema.mjs 幂等迁移已建立）：
//   idx_products_title / idx_products_category / idx_products_dept /
//   idx_products_price / idx_products_created / idx_products_status。
// fileScope: src/search/**

import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { PRODUCT_STATUS } from '../shared/constants.mjs';

// 排序白名单（防 SQL 注入）：仅允许受控排序列与方向，任何其它值回退 newest。
const SORT_ORDER = Object.freeze({
  newest: 'p.created_at DESC, p.id DESC',
  price_asc: 'p.price_cents ASC, p.id ASC',
  price_desc: 'p.price_cents DESC, p.id DESC',
});

// 分页边界：防止无界 OFFSET / LIMIT 拖垮万级数据集（NFR-01）。
const MAX_PAGE_LIMIT = 200;
const DEFAULT_PAGE_LIMIT = 20;

/** 商品行 -> DTO。priceCents 保持整数分，绝不输出浮点金额。 */
function toDto(row) {
  return {
    id: Number(row.id),
    sellerId: Number(row.seller_id),
    title: row.title,
    description: row.description ?? '',
    condition: row.condition ?? '',
    category: row.category ?? '',
    dept: row.dept ?? '',
    campus: row.campus ?? '',
    priceCents: Number(row.price_cents),
    status: row.status,
    createdAt: Number(row.created_at),
    publishedAt: row.published_at ? Number(row.published_at) : null,
  };
}

/** 规范化可选文本过滤值：非字符串 -> 空串，并去除首尾空白。 */
function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 规范化价格区间边界为整数分或 null；非法值抛 DomainError（NFR-02）。 */
function normalizeCents(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, `${label} 必须为 >= 0 的整数分`);
  }
  return n;
}

/** 规范化排序字段：非白名单值一律回退 newest。 */
function normalizeSort(sort) {
  return SORT_ORDER[sort] ? sort : 'newest';
}

/**
 * 构建参数化 WHERE 子句与 ORDER BY 白名单，供查询与计数复用。
 * 返回 { where, orderBy, bindings }。
 * where 形如：
 *   p.status = ? AND (p.title LIKE ? OR p.description LIKE ?)
 *   AND p.category = ? AND p.dept = ? AND p.price_cents >= ? AND p.price_cents <= ?
 *
 * 关键词使用 LIKE（SQLite 端执行，命中 idx_products_title / idx_products_* 组合）；
 * 分类 / 院系 / 价格区间分别命中 idx_products_category / idx_products_dept /
 * idx_products_price 索引，绝不将结果集拉到进程内再做数组过滤。
 */
export function buildSearchPlan({
  keyword, category, dept, minCents, maxCents,
  sort = 'newest',
  status = PRODUCT_STATUS.PUBLISHED,
} = {}) {
  const where = ['p.status = ?'];
  const bindings = [status];

  const kw = normalizeText(keyword);
  if (kw !== '') {
    where.push('(p.title LIKE ? OR p.description LIKE ?)');
    const like = `%${kw}%`;
    bindings.push(like, like);
  }

  const cat = normalizeText(category);
  if (cat !== '') {
    where.push('p.category = ?');
    bindings.push(cat);
  }

  const deptv = normalizeText(dept);
  if (deptv !== '') {
    where.push('p.dept = ?');
    bindings.push(deptv);
  }

  if (minCents !== undefined && minCents !== null && minCents !== '') {
    where.push('p.price_cents >= ?');
    bindings.push(Number(minCents));
  }
  if (maxCents !== undefined && maxCents !== null && maxCents !== '') {
    where.push('p.price_cents <= ?');
    bindings.push(Number(maxCents));
  }

  const orderBy = SORT_ORDER[normalizeSort(sort)];
  return { where: where.join(' AND '), orderBy, bindings };
}

/** 已发布商品计数（用于运营看板或分页 total）。 */
export function countPublished(db) {
  const row = db.prepare('SELECT COUNT(*) AS c FROM products WHERE status = ?').get(PRODUCT_STATUS.PUBLISHED);
  return Number(row.c);
}

/**
 * 组合筛选与排序（FR-03 / NFR-01）。
 * 返回 { total, items, page: { limit, offset } }。
 * 所有过滤均在 SQLite 端完成，命中 idx_products_* 索引；支持组合筛选与
 * 发布时间（newest）/ 价格（price_asc / price_desc）排序。
 */
export function searchProducts(db, {
  keyword, category, dept, minCents, maxCents,
  sort = 'newest', limit = DEFAULT_PAGE_LIMIT, offset = 0,
  status = PRODUCT_STATUS.PUBLISHED,
} = {}) {
  // 价格区间合法性校验：金额仍为整数分，比较不做浮点转换（NFR-02）。
  const lo = normalizeCents(minCents, 'minCents');
  const hi = normalizeCents(maxCents, 'maxCents');
  if (lo !== null && hi !== null && lo > hi) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '价格区间非法：minCents 不能大于 maxCents');
  }

  const { where, orderBy, bindings } = buildSearchPlan({
    keyword, category, dept, minCents, maxCents, sort, status,
  });

  const safeLimit = Math.min(Math.max(Number(limit) || DEFAULT_PAGE_LIMIT, 1), MAX_PAGE_LIMIT);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const countRow = db.prepare(`SELECT COUNT(*) AS c FROM products p WHERE ${where}`).get(...bindings);
  const total = Number(countRow.c);

  const sql = `SELECT * FROM products p WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).all(...bindings, safeLimit, safeOffset);

  return {
    total,
    items: rows.map(toDto),
    page: { limit: safeLimit, offset: safeOffset },
  };
}

/**
 * 绑定某个 SQLite DatabaseSync 实例的搜索引擎工厂，供 Web 层按需注入。
 * 返回 { search, countPublished, list }。
 *   search  = searchProducts 的绑定版本（返回 { total, items, page }）。
 *   list    = 便捷绑定（直接返回商品数组，供列表页渲染）。
 */
export function createSearchEngine(db) {
  return {
    search: (args) => searchProducts(db, args),
    countPublished: () => countPublished(db),
    list: (args) => searchProducts(db, args).items,
  };
}

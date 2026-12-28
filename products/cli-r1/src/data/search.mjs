/**
 * 商品搜索（FR-03 / NFR-01）：SQLite 参数化查询 + 复合索引 + FTS5 trigram。
 *
 * - 关键词 ≥ 3 个字符：命中 `products_fts MATCH ?`（trigram 索引）；
 * - 关键词 1–2 个字符：参数化 `LIKE ? ESCAPE '\'`（`likeContains` 转义通配符）；
 * - category / department / 价格区间 / 排序 / 分页全部在 SQL 中完成，仅返回 on_sale 商品；
 * - 排序：newest → published_at DESC, id DESC；price_asc / price_desc → price_cents。
 */
import { SEARCH_SORTS, likeContains, parseProductSearchQuery } from '../shared/index.mjs';
import { all, get } from './sql.mjs';
import { loadViews } from './products.mjs';

const ORDER_BY = Object.freeze({
  [SEARCH_SORTS.NEWEST]: 'p.published_at DESC, p.id DESC',
  [SEARCH_SORTS.PRICE_ASC]: 'p.price_cents ASC, p.published_at DESC, p.id DESC',
  [SEARCH_SORTS.PRICE_DESC]: 'p.price_cents DESC, p.published_at DESC, p.id DESC',
});

const SELECT_WITH_SELLER = `SELECT p.*, u.name AS seller_name, u.credit_score AS seller_credit_score
  FROM products p JOIN users u ON u.id = p.seller_id`;

function charLength(text) {
  return Array.from(text).length;
}

/** FTS5 短语查询：把关键词包成双引号短语，内部双引号按 FTS5 规则转义。 */
function ftsPhrase(keyword) {
  return `"${keyword.replace(/"/g, '""')}"`;
}

/**
 * 搜索商品（接受原始 URL 查询对象或 parseProductSearchQuery 的结果）。
 * @returns {{ items: object[], page: number, pageSize: number, total: number, totalPages: number, sort: string }}
 */
export function searchProducts(db, rawQuery = {}) {
  const query = parseProductSearchQuery(rawQuery ?? {});
  const where = ["p.status = 'on_sale'"];
  const params = [];

  if (query.keyword) {
    if (charLength(query.keyword) >= 3) {
      where.push('p.rowid IN (SELECT rowid FROM products_fts WHERE products_fts MATCH ?)');
      params.push(ftsPhrase(query.keyword));
    } else {
      where.push("(p.title LIKE ? ESCAPE '\\' OR p.description LIKE ? ESCAPE '\\')");
      const pattern = likeContains(query.keyword);
      params.push(pattern, pattern);
    }
  }
  if (query.category) { where.push('p.category = ?'); params.push(query.category); }
  if (query.department) { where.push('p.department = ?'); params.push(query.department); }
  if (query.minPriceCents !== null && query.minPriceCents !== undefined) {
    where.push('p.price_cents >= ?');
    params.push(query.minPriceCents);
  }
  if (query.maxPriceCents !== null && query.maxPriceCents !== undefined) {
    where.push('p.price_cents <= ?');
    params.push(query.maxPriceCents);
  }

  const whereSql = where.join(' AND ');
  const totalRow = get(db, `SELECT COUNT(*) AS total FROM products p WHERE ${whereSql}`, ...params);
  const total = Number(totalRow?.total ?? 0);
  const orderBy = ORDER_BY[query.sort] ?? ORDER_BY[SEARCH_SORTS.NEWEST];
  const rows = all(
    db,
    `${SELECT_WITH_SELLER} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    ...params,
    query.limit,
    query.offset,
  );
  return {
    items: loadViews(db, rows),
    page: query.page,
    pageSize: query.pageSize,
    total,
    totalPages: Math.ceil(total / query.pageSize),
    sort: query.sort,
  };
}

/** 统计满足条件的在售商品数（看板/测试辅助）。 */
export function countOnSaleProducts(db, { category, department } = {}) {
  const where = ["status = 'on_sale'"];
  const params = [];
  if (category) { where.push('category = ?'); params.push(category); }
  if (department) { where.push('department = ?'); params.push(department); }
  const row = get(db, `SELECT COUNT(*) AS total FROM products WHERE ${where.join(' AND ')}`, ...params);
  return Number(row?.total ?? 0);
}

export const search = Object.freeze({ searchProducts, countOnSaleProducts });

export default search;

// src/data/repo/catalog.mjs
// 商品 / 图片 / 库存持久化仓储（FR-02 / FR-03 / NFR-01 / FR-11）。
// 商品价格以整数分存储（NFR-02）；搜索/筛选基于 SQLite 索引查询（NFR-01）。

import { withTx } from './tx.mjs';
import { DomainError, ErrorCode } from '../../shared/error-code.mjs';
import { PRODUCT_STATUS } from '../../shared/constants.mjs';
import { assertIntegerCents, formatCents } from '../../shared/money.mjs';
import { appendAudit, structuredLog } from '../../shared/audit.mjs';

/**
 * 发布商品（FR-02）：标题、描述、成色、价格（整数分）、校区、分类、院系。
 * 初始状态 pending（待审核，FR-11）。
 */
export function createProduct(db, {
  sellerId, title, description, condition, category, dept, campus, priceCents, images,
} = {}) {
  assertIntegerCents(priceCents, 'priceCents');
  if (typeof title !== 'string' || !title.trim()) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'title 不能为空');
  }
  if (!Number.isInteger(sellerId) || sellerId <= 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'sellerId 非法');
  }

  return withTx(db, (tx) => {
    const now = Date.now();
    const info = tx.prepare(
      `INSERT INTO products
         (seller_id, title, description, condition, category, dept, campus, price_cents, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      sellerId, title.trim(), description ?? null, condition ?? null,
      category ?? null, dept ?? null, campus ?? null,
      priceCents, PRODUCT_STATUS.PENDING, now
    );
    const productId = Number(info.lastInsertRowid);

    // 库存默认 1（校园二手通常单件），可后续调整。
    tx.prepare('INSERT INTO inventory (product_id, quantity, reserved) VALUES (?, ?, 0)')
      .run(productId, 1);

    if (Array.isArray(images) && images.length > 0) {
      addProductImages(tx, productId, images);
    }

    appendAudit(tx, {
      actorId: sellerId, objectType: 'product', objectId: String(productId),
      beforeState: null, afterState: PRODUCT_STATUS.PENDING, reason: 'seller_publish',
    });
    return getProduct(tx, productId);
  });
}

/** 写入商品图片（FR-02 最多九张，自动压缩由上传层完成，此处只持久化元数据）。 */
function addProductImages(db, productId, images) {
  const insert = db.prepare(
    `INSERT INTO product_images (product_id, image_key, position, size_bytes) VALUES (?, ?, ?, ?)`
  );
  images.slice(0, 9).forEach((img, i) => {
    const key = typeof img === 'string' ? img : img?.imageKey ?? img?.key ?? `img-${productId}-${i}`;
    const size = typeof img === 'object' && img != null ? (img.size ?? img.sizeBytes ?? 0) : 0;
    insert.run(productId, key, i, Number(size) || 0);
  });
}

/** 按 ID 取商品（含图片列表）。金额展示使用 formatCents，不引入浮点运算。 */
export function getProduct(db, id) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!row) return null;
  const images = db
    .prepare('SELECT image_key, position, size_bytes FROM product_images WHERE product_id = ? ORDER BY position')
    .all(id);
  const inv = db.prepare('SELECT quantity, reserved FROM inventory WHERE product_id = ?').get(id);
  return {
    id: row.id,
    sellerId: row.seller_id,
    title: row.title,
    description: row.description,
    condition: row.condition,
    category: row.category,
    dept: row.dept,
    campus: row.campus,
    priceCents: row.price_cents,
    priceYuan: formatCents(row.price_cents),
    status: row.status,
    createdAt: row.created_at,
    publishedAt: row.published_at,
    images: images.map((i) => ({ imageKey: i.image_key, position: i.position, sizeBytes: i.size_bytes })),
    quantity: inv ? inv.quantity : 0,
    reserved: inv ? inv.reserved : 0,
    available: inv ? Math.max(0, inv.quantity - inv.reserved) : 0,
  };
}

/** 设置库存数量（幂等 upsert）。 */
export function setInventory(db, productId, quantity) {
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, 'quantity 必须为非负整数');
  }
  db.prepare(
    `INSERT INTO inventory (product_id, quantity, reserved) VALUES (?, ?, 0)
     ON CONFLICT(product_id) DO UPDATE SET quantity = excluded.quantity`
  ).run(productId, quantity);
  return getProduct(db, productId);
}

/** 变更商品状态（审核通过 / 下架 / 售出），记录审计（FR-11）。 */
export function updateProductStatus(db, productId, status, { actorId, reason } = {}) {
  if (!Object.values(PRODUCT_STATUS).includes(status)) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, `非法商品状态：${status}`);
  }
  return withTx(db, (tx) => {
    const row = tx.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    if (!row) throw new DomainError(ErrorCode.NOT_FOUND, '商品不存在');
    const now = Date.now();
    tx.prepare(
      `UPDATE products SET status = ?, published_at = ? WHERE id = ?`
    ).run(status, status === PRODUCT_STATUS.PUBLISHED ? now : row.published_at, productId);
    appendAudit(tx, {
      actorId: actorId ?? null, objectType: 'product', objectId: String(productId),
      beforeState: row.status, afterState: status, reason: reason ?? 'status_update',
    });
    structuredLog({ level: 'info', event: 'product.status_update', data: { productId, from: row.status, to: status, actorId: actorId ?? null } });
    return getProduct(tx, productId);
  });
}

/**
 * 组合筛选搜索（FR-03 / NFR-01）：关键词、分类、院系、价格区间、排序。
 * 完全基于 SQLite 查询与索引，不做进程内数组过滤。
 */
export function searchProducts(db, {
  keyword, category, dept, minCents, maxCents, sort = 'created', order = 'desc',
  limit = 50, offset = 0, includeStatus = [PRODUCT_STATUS.PUBLISHED],
} = {}) {
  const where = [];
  const params = [];

  if (includeStatus && includeStatus.length > 0) {
    where.push(`status IN (${includeStatus.map(() => '?').join(',')})`);
    params.push(...includeStatus);
  }
  if (keyword != null && String(keyword).trim() !== '') {
    where.push('(title LIKE ? OR description LIKE ?)');
    const kw = `%${String(keyword).trim()}%`;
    params.push(kw, kw);
  }
  if (category != null && String(category).trim() !== '') {
    where.push('category = ?');
    params.push(String(category).trim());
  }
  if (dept != null && String(dept).trim() !== '') {
    where.push('dept = ?');
    params.push(String(dept).trim());
  }
  if (minCents !== undefined && minCents !== null && minCents !== '') {
    where.push('price_cents >= ?');
    params.push(Number(minCents));
  }
  if (maxCents !== undefined && maxCents !== null && maxCents !== '') {
    where.push('price_cents <= ?');
    params.push(Number(maxCents));
  }

  const orderCol = sort === 'price' ? 'price_cents' : 'created_at';
  const direction = String(order).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const sql = `SELECT id FROM products ${whereSql} ORDER BY ${orderCol} ${direction}, id DESC LIMIT ? OFFSET ?`;
  const countSql = `SELECT COUNT(*) AS n FROM products ${whereSql}`;

  const countRow = db.prepare(countSql).get(...params);
  const ids = db.prepare(sql).all(...params, limit, offset).map((r) => r.id);

  return {
    total: Number(countRow.n),
    items: ids.map((id) => getProduct(db, id)),
  };
}

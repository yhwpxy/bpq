// src/data/catalog.mjs
// 数据模型与持久化：商品 / 库存 / 图片 / 搜索（FR-02 / FR-03 / NFR-01）。
// 商品与库存持久化到 SQLite；搜索基于 SQLite 索引组合筛选与排序，禁止内存过滤。
// 金额一律整数分（NFR-02）。
// fileScope: src/data/**

import { PRODUCT_STATUS, IMAGE_LIMITS } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { yuanToCents } from '../shared/money.mjs';

/** 商品行 -> DTO。priceCents 保持整数分。 */
function toProductDto(row) {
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

/**
 * 卖家发布商品（FR-02）。price 可用“元”字符串或整数分。
 * 同一事务内写入商品、库存与图片，保证一致性（NFR-03）。
 */
export function createProduct(db, {
  sellerId, title, description, condition, category, dept, campus, priceCents, price, images = [], status = PRODUCT_STATUS.PENDING,
}) {
  if (typeof title !== 'string' || title.trim() === '') {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '标题不能为空');
  }
  let cents;
  if (Number.isInteger(priceCents)) {
    cents = priceCents;
  } else if (price !== undefined && price !== null) {
    cents = yuanToCents(price);
  } else {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '价格缺失');
  }
  if (!Number.isInteger(cents) || cents < 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '价格必须为 >= 0 的整数分');
  }
  if (!Array.isArray(images) || images.length > IMAGE_LIMITS.MAX_IMAGES_PER_PRODUCT) {
    throw new DomainError(ErrorCode.IMAGE_COUNT_EXCEEDED, `图片最多 ${IMAGE_LIMITS.MAX_IMAGES_PER_PRODUCT} 张`);
  }

  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const info = db.prepare(
      `INSERT INTO products
         (seller_id, title, description, condition, category, dept, campus, price_cents, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(sellerId, title, description ?? '', condition ?? '', category ?? '', dept ?? '', campus ?? '', cents, status, now);
    const productId = Number(info.lastInsertRowid);

    // 初始库存数量，默认 1（校内二手多为单品）。
    db.prepare(
      'INSERT INTO inventory (product_id, quantity, reserved) VALUES (?, 1, 0)'
    ).run(productId);

    images.forEach((img, i) => {
      const key = img?.key ?? img?.imageKey ?? `img_${productId}_${i}`;
      const size = img?.size ?? img?.sizeBytes ?? 0;
      if (size > IMAGE_LIMITS.MAX_IMAGE_BYTES) {
        throw new DomainError(ErrorCode.IMAGE_TOO_LARGE, '单张图片超过 5MB');
      }
      db.prepare(
        'INSERT INTO product_images (product_id, image_key, position, size_bytes) VALUES (?, ?, ?, ?)'
      ).run(productId, key, i, size);
    });
    db.exec('COMMIT');
    return getProduct(db, productId);
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/** 设置商品库存数量（可覆盖默认 1）。 */
export function setInventory(db, productId, quantity) {
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new DomainError(ErrorCode.INVALID_ARGUMENT, '库存数量必须为 >= 0 整数');
  }
  db.prepare(
    `INSERT INTO inventory (product_id, quantity, reserved) VALUES (?, ?, 0)
     ON CONFLICT(product_id) DO UPDATE SET quantity = excluded.quantity`
  ).run(productId, quantity);
}

/** 按 id 取商品（含库存余量）。 */
export function getProduct(db, id) {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!row) return null;
  const inv = db.prepare('SELECT quantity, reserved FROM inventory WHERE product_id = ?').get(id);
  const dto = toProductDto(row);
  dto.quantity = inv ? Number(inv.quantity) : 0;
  dto.reserved = inv ? Number(inv.reserved) : 0;
  dto.available = dto.quantity - dto.reserved;
  dto.images = db.prepare(
    'SELECT image_key AS key, position, size_bytes FROM product_images WHERE product_id = ? ORDER BY position ASC'
  ).all(id).map((r) => ({ key: r.key, position: Number(r.position), sizeBytes: Number(r.size_bytes) }));
  return dto;
}

/**
 * 组合筛选与排序（FR-03 / NFR-01）。
 * 关键词 LIKE、分类、院系、价格区间，排序 created_at DESC 或 price_cents ASC。
 * 全部通过 SQLite 参数化查询 + 索引执行，禁止内存数组过滤。
 */
export function searchProducts(db, {
  keyword, category, dept, minCents, maxCents, sort = 'newest', limit = 50, offset = 0, status = PRODUCT_STATUS.PUBLISHED,
}) {
  const where = ['status = ?'];
  const params = [status];
  if (keyword) {
    where.push('(title LIKE ? OR description LIKE ?)');
    const like = `%${keyword}%`;
    params.push(like, like);
  }
  if (category) { where.push('category = ?'); params.push(category); }
  if (dept) { where.push('dept = ?'); params.push(dept); }
  if (minCents !== undefined && minCents !== null && minCents !== '') {
    where.push('price_cents >= ?'); params.push(Number(minCents));
  }
  if (maxCents !== undefined && maxCents !== null && maxCents !== '') {
    where.push('price_cents <= ?'); params.push(Number(maxCents));
  }

  let orderBy = 'created_at DESC, id DESC';
  if (sort === 'price_asc') orderBy = 'price_cents ASC, id ASC';
  else if (sort === 'price_desc') orderBy = 'price_cents DESC, id DESC';

  const sql = `SELECT * FROM products WHERE ${where.join(' AND ')} ORDER BY ${orderBy} LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).all(...params, Number(limit), Number(offset));
  return rows.map(toProductDto);
}

/** 更新商品状态（审核/上架/下架）。返回是否变更。 */
export function setProductStatus(db, productId, status) {
  const info = db.prepare('UPDATE products SET status = ? WHERE id = ?').run(status, productId);
  if (status === PRODUCT_STATUS.PUBLISHED) {
    db.prepare('UPDATE products SET published_at = ? WHERE id = ?').run(Date.now(), productId);
  }
  return Number(info.changes) > 0;
}

/** 列表商品（管理后台用）。 */
export function listProducts(db, { status, limit = 100, offset = 0 } = {}) {
  let sql = 'SELECT * FROM products';
  const params = [];
  if (status) { sql += ' WHERE status = ?'; params.push(status); }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  return db.prepare(sql).all(...params, Number(limit), Number(offset)).map(toProductDto);
}

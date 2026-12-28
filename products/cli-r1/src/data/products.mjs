/**
 * products / product_images 仓储（FR-02 / FR-11 / NFR-02 / NFR-07）。
 * 商品必须由 publish() 写入 SQLite（不允许样例数组冒充数据源）；价格/库存始终以 DB 为准。
 */
import {
  AppError, ERROR_CODES, PRODUCT_STATUS, PRODUCT_STATUS_VALUES,
  newId, nowIso, validateImageFiles, validateProductInput,
} from '../shared/index.mjs';
import { withWriteTransaction } from './tx.mjs';
import { writeAudit } from './audit.mjs';
import { all, get, placeholders, run } from './sql.mjs';
import { productRowToView } from './mappers.mjs';

const WITH_SELLER = `SELECT p.*, u.name AS seller_name, u.credit_score AS seller_credit_score
  FROM products p JOIN users u ON u.id = p.seller_id`;

function groupImages(rows) {
  const map = new Map();
  for (const row of rows) {
    const list = map.get(row.product_id);
    if (list) list.push(row);
    else map.set(row.product_id, [row]);
  }
  return map;
}

export function listImages(db, productId) {
  return all(db, 'SELECT * FROM product_images WHERE product_id = ? ORDER BY sort_order ASC, id ASC', productId);
}

export function imagesByProductIds(db, productIds) {
  const ids = [...new Set(productIds)].filter(Boolean);
  if (ids.length === 0) return new Map();
  const rows = all(
    db,
    `SELECT * FROM product_images WHERE product_id IN (${placeholders(ids.length)}) ORDER BY sort_order ASC, id ASC`,
    ...ids,
  );
  return groupImages(rows);
}

/** 按 id 查询商品行（含卖家姓名/信用分）。 */
export function findById(db, id) {
  return get(db, `${WITH_SELLER} WHERE p.id = ?`, id);
}

/** 批量行 → 契约商品视图（附带图片与卖家）。 */
export function loadViews(db, rows) {
  if (!rows || rows.length === 0) return [];
  const grouped = imagesByProductIds(db, rows.map((row) => row.id));
  return rows.map((row) => productRowToView(row, { images: grouped.get(row.id) ?? [] }));
}

/** 单个商品视图（不存在返回 null）。 */
export function loadView(db, id) {
  const row = findById(db, id);
  if (!row) return null;
  return productRowToView(row, { images: listImages(db, id) });
}

function normalizeImageInput(image, index) {
  return {
    id: image.id ?? newId('img'),
    fileName: String(image.fileName ?? image.file_name ?? image.file ?? '').trim(),
    mimeType: String(image.mimeType ?? image.mime_type ?? image.contentType ?? image.type ?? '').trim().toLowerCase(),
    sizeBytes: image.sizeBytes ?? image.size_bytes ?? image.size ?? 0,
    width: image.width ?? null,
    height: image.height ?? null,
    sortOrder: image.sortOrder ?? image.sort_order ?? index,
  };
}

/**
 * 发布商品（初始 pending_review）并写入图片元数据 + product.submitted 审计（同一写事务）。
 * @param {object} input 原始或已校验的发布输入（title/description/condition/price|priceCents/campus/...）
 * @param {Array<object>} [images] 已压缩落盘的图片元数据 [{ fileName, mimeType, sizeBytes, width, height }]
 * @param {{ sellerId: string, now?: string }} options
 */
export function createProduct(db, input, images = [], options = {}) {
  const sellerId = options.sellerId ?? input?.sellerId ?? input?.seller_id;
  if (!sellerId) throw new TypeError('createProduct 需要 sellerId');
  const normalized = validateProductInput(input ?? {});
  const imageInputs = Array.isArray(images) && images.length > 0
    ? images
    : (Array.isArray(input?.images) ? input.images : []);
  const validatedImages = validateImageFiles(imageInputs.map((image, index) => normalizeImageInput(image, index)));
  const now = options.now ?? nowIso();
  const productId = options.id ?? newId('prd');

  return withWriteTransaction(db, (tx) => {
    const seller = get(tx, 'SELECT id, role FROM users WHERE id = ?', sellerId);
    if (!seller) throw new AppError(ERROR_CODES.VALIDATION_ERROR, '卖家账号不存在', { details: { field: 'sellerId' } });
    run(
      tx,
      `INSERT INTO products (id, seller_id, title, description, condition, price_cents, campus, category, department,
         stock, status, fulfillment, review_reason, reviewed_by, created_at, updated_at, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL)`,
      productId, sellerId, normalized.title, normalized.description, normalized.condition, normalized.priceCents,
      normalized.campus, normalized.category, normalized.department, normalized.stock,
      PRODUCT_STATUS.PENDING_REVIEW, normalized.fulfillment, now, now,
    );
    validatedImages.forEach((image, index) => {
      const meta = imageInputs[index];
      const fileName = String(meta.fileName ?? meta.file_name ?? '').trim() || `${productId}_${index}`;
      run(
        tx,
        `INSERT INTO product_images (id, product_id, file_name, mime_type, size_bytes, width, height, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        meta.id ?? newId('img'), productId, fileName, image.mimeType, image.sizeBytes,
        meta.width ?? null, meta.height ?? null, meta.sortOrder ?? index, now,
      );
    });
    writeAudit(tx, {
      actorId: sellerId,
      actorRole: seller.role,
      action: 'product.submitted',
      objectType: 'product',
      objectId: productId,
      beforeState: null,
      afterState: { status: PRODUCT_STATUS.PENDING_REVIEW, title: normalized.title, priceCents: normalized.priceCents, stock: normalized.stock },
      createdAt: now,
    });
    return loadView(tx, productId);
  });
}

/** 更新商品状态（底层；审核流程请使用 reviewProduct 以获得状态校验与审计）。 */
export function updateStatus(db, productId, patch = {}) {
  const status = patch.status;
  if (!PRODUCT_STATUS_VALUES.includes(status)) {
    throw new AppError(ERROR_CODES.PRODUCT_INVALID_STATUS, `非法的商品状态：${String(status)}`);
  }
  const now = patch.now ?? nowIso();
  const result = run(
    db,
    `UPDATE products SET status = ?, review_reason = COALESCE(?, review_reason), reviewed_by = COALESCE(?, reviewed_by),
       published_at = COALESCE(?, published_at), updated_at = ? WHERE id = ?`,
    status, patch.reviewReason ?? null, patch.reviewedBy ?? null, patch.publishedAt ?? null, now, productId,
  );
  return result.changes === 1 ? findById(db, productId) : null;
}

const REVIEW_RULES = Object.freeze({
  approve: { from: PRODUCT_STATUS.PENDING_REVIEW, to: PRODUCT_STATUS.ON_SALE, action: 'product.approved', needReason: false },
  reject: { from: PRODUCT_STATUS.PENDING_REVIEW, to: PRODUCT_STATUS.REJECTED, action: 'product.rejected', needReason: true },
  delist: { from: PRODUCT_STATUS.ON_SALE, to: PRODUCT_STATUS.DELISTED, action: 'product.delisted', needReason: true },
});

/**
 * 运营审核/下架（FR-11）：approve / reject / delist，校验起始状态与必填原因，写 product.* 审计。
 * @param {{ productId: string, action: 'approve' | 'reject' | 'delist', adminId: string, reason?: string | null, ip?: string | null, now?: string }} input
 */
export function reviewProduct(db, input = {}) {
  const rule = REVIEW_RULES[input.action];
  if (!rule) throw new AppError(ERROR_CODES.PRODUCT_INVALID_STATUS, `未知的审核动作：${String(input.action)}`);
  const reasonText = input.reason === null || input.reason === undefined ? '' : String(input.reason).trim();
  if (rule.needReason && !reasonText) {
    throw new AppError(ERROR_CODES.ADMIN_REASON_REQUIRED, '必须填写操作原因', { details: { field: 'reason' } });
  }
  const now = input.now ?? nowIso();
  return withWriteTransaction(db, (tx) => {
    const row = findById(tx, input.productId);
    if (!row) throw new AppError(ERROR_CODES.PRODUCT_NOT_FOUND, '商品不存在', { details: { productId: input.productId } });
    if (row.status !== rule.from) {
      throw new AppError(ERROR_CODES.PRODUCT_INVALID_STATUS, `商品当前状态 ${row.status} 不允许执行 ${input.action}`, {
        details: { from: row.status, action: input.action, expected: rule.from },
      });
    }
    const publishedAt = rule.to === PRODUCT_STATUS.ON_SALE ? now : null;
    const result = run(
      tx,
      `UPDATE products SET status = ?, review_reason = ?, reviewed_by = ?, published_at = COALESCE(?, published_at), updated_at = ?
       WHERE id = ? AND status = ?`,
      rule.to, reasonText || null, input.adminId ?? null, publishedAt, now, row.id, rule.from,
    );
    if (result.changes !== 1) {
      throw new AppError(ERROR_CODES.PRODUCT_INVALID_STATUS, '商品状态已变化，请刷新后重试', { details: { productId: row.id } });
    }
    writeAudit(tx, {
      actorId: input.adminId ?? null,
      actorRole: 'admin',
      action: rule.action,
      objectType: 'product',
      objectId: row.id,
      beforeState: { status: row.status },
      afterState: { status: rule.to, reason: reasonText || null },
      reason: reasonText || null,
      ip: input.ip ?? null,
      createdAt: now,
    });
    return { product: loadView(tx, row.id), from: row.status, to: rule.to, action: input.action, auditAction: rule.action };
  });
}

/** 卖家本人全部商品（含待审核/驳回/下架）。 */
export function listBySeller(db, sellerId) {
  const rows = all(db, `${WITH_SELLER} WHERE p.seller_id = ? ORDER BY p.created_at DESC, p.id DESC`, sellerId);
  return loadViews(db, rows);
}

/** 条件扣减库存：仅 on_sale 且库存充足时成功（防超卖最终依据）。返回是否扣减成功。 */
export function decrementStock(db, productId, quantity, now = nowIso()) {
  const result = run(
    db,
    `UPDATE products SET stock = stock - ?, updated_at = ? WHERE id = ? AND status = 'on_sale' AND stock >= ?`,
    quantity, now, productId, quantity,
  );
  return result.changes === 1;
}

/** 回补库存（取消订单/退款入账时在同一写事务内调用）。 */
export function restock(db, productId, quantity, now = nowIso()) {
  return run(db, 'UPDATE products SET stock = stock + ?, updated_at = ? WHERE id = ?', quantity, now, productId).changes;
}

export const products = Object.freeze({
  listImages, imagesByProductIds, findById, loadViews, loadView, createProduct, updateStatus,
  reviewProduct, listBySeller, decrementStock, restock,
});

export default products;

// src/catalog/p2-t2-impl.mjs
// P2.T2 — 商品发布与媒体存储模块（FR-02）。
// 职责：卖家发布商品（标题/描述/成色/价格/校区）、一次上传最多九张图片并自动压缩、
//       图片大小校验、媒体存储抽象（可水平扩展）、调用数据层在 SQLite 事务内落库。
// 统一术语表：EnrollmentTicket(选课凭证) / JournalEntry(复式记账分录) / ReworkLoop(有界返工回滚环) / TwinGraph(孪生图)。
// 本模块术语：OrderStateMachine(订单状态机) / StockPreoccupy(库存预占)。
// fileScope: src/catalog/**

import { deflate, inflate } from 'node:zlib';
import { PRODUCT_STATUS, IMAGE_LIMITS } from '../shared/constants.mjs';
import { DomainError, ErrorCode } from '../shared/error-code.mjs';
import { yuanToCents, formatCents } from '../shared/money.mjs';
import { createProduct, getProduct } from '../data/catalog.mjs';

// ============================================================================
// 领域常量（严格命名契约，禁止临时别名）
// ============================================================================

/** 成色枚举。 */
export const CONDITION = Object.freeze({
  BRAND_NEW: 'brand_new',   // 全新
  LIKE_NEW: 'like_new',     // 几乎全新
  GOOD: 'good',             // 良好
  FAIR: 'fair',             // 一般
  POOR: 'poor',             // 较差
});

export const CONDITION_LABELS = Object.freeze({
  [CONDITION.BRAND_NEW]: '全新',
  [CONDITION.LIKE_NEW]: '几乎全新',
  [CONDITION.GOOD]: '良好',
  [CONDITION.FAIR]: '一般',
  [CONDITION.POOR]: '较差',
});

// 图片约束（与 shared/IMAGE_LIMITS 对齐，语义等价）
export const MAX_IMAGES = IMAGE_LIMITS.MAX_IMAGES_PER_PRODUCT; // 9
export const MAX_IMAGE_BYTES = IMAGE_LIMITS.MAX_IMAGE_BYTES;   // 5 MB
export const IMAGE_MIME_ALLOWLIST = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);

// 文案长度约束
export const TITLE_MAX = 80;
export const DESCRIPTION_MAX = 2000;
export const CAMPUS_MAX = 64;

// ============================================================================
// 图片压缩（自动压缩；默认使用 zlib deflate 无损基线，接口可替换为像素级压缩）
// ============================================================================

/** 将 Buffer 或 Uint8Array 归一为 Buffer。 */
function toBuffer(buf) {
  if (Buffer.isBuffer(buf)) return buf;
  if (buf instanceof Uint8Array) return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  return null;
}

/**
 * 压缩图片字节，返回压缩后 Buffer（Promise 化）。
 * @param {Buffer|Uint8Array} buf 原始图片字节
 * @returns {Promise<Buffer>}
 */
export function compressImage(buf) {
  const b = toBuffer(buf);
  if (!b) return Promise.reject(new TypeError('图片数据必须为 Buffer'));
  return new Promise((resolve, reject) => {
    deflate(b, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/**
 * 解压图片字节，返回原始 Buffer（Promise 化）。
 * @param {Buffer|Uint8Array} buf 压缩字节
 * @returns {Promise<Buffer>}
 */
export function decompressImage(buf) {
  const b = toBuffer(buf);
  if (!b) return Promise.reject(new TypeError('压缩数据必须为 Buffer'));
  return new Promise((resolve, reject) => {
    inflate(b, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

/**
 * 校验单张上传图片（大小与 MIME 白名单）。
 * @param {{buffer:Buffer, mime:string, size?:number}} image
 * @returns {{ok:boolean, error?:string}}
 */
export function validateImage(image) {
  if (!image || !Buffer.isBuffer(image.buffer)) return { ok: false, error: '图片数据无效' };
  const size = image.size ?? image.buffer.length;
  if (size <= 0) return { ok: false, error: '图片为空' };
  if (size > MAX_IMAGE_BYTES) {
    return { ok: false, error: `单张图片不得超过 ${MAX_IMAGE_BYTES / 1024 / 1024} MB` };
  }
  if (!IMAGE_MIME_ALLOWLIST.includes(image.mime)) {
    return { ok: false, error: '仅支持 jpeg/png/webp 图片' };
  }
  return { ok: true };
}

// ============================================================================
// 媒体存储抽象（可水平扩展：默认 SQLite 落库，可替换为对象存储实现）
// ============================================================================

/** 幂等创建媒体表（真实持久化，服务重启后可恢复）。 */
export function ensureMediaTable(db) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS catalog_media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mime TEXT NOT NULL,
      bytes BLOB NOT NULL,
      original_size INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`
  );
  db.exec('CREATE INDEX IF NOT EXISTS idx_catalog_media_created ON catalog_media(created_at)');
}

/**
 * 媒体存储接口。默认将压缩后的图片字节持久化到 SQLite（catalog_media 表），
 * 满足真实持久化与重启恢复要求；可通过注入替换为对象存储实现以水平扩展。
 */
export class MediaStore {
  /** @param {object} db node:sqlite DatabaseSync 实例 */
  constructor(db) {
    if (!db) throw new Error('MediaStore 需要 node:sqlite 数据库实例');
    this.db = db;
    ensureMediaTable(db);
  }

  /**
   * 存储一张图片（自动压缩），返回 image_key（`media:<id>`）。
   * @param {{buffer:Buffer, mime:string, size?:number}} image
   * @returns {Promise<string>} image_key
   */
  async store(image) {
    const v = validateImage(image);
    if (!v.ok) throw new DomainError(ErrorCode.IMAGE_TOO_LARGE, v.error);
    const compressed = await compressImage(image.buffer);
    const info = this.db
      .prepare('INSERT INTO catalog_media (mime, bytes, original_size, created_at) VALUES (?, ?, ?, ?)')
      .run(image.mime, compressed, image.buffer.length, Date.now());
    return `media:${Number(info.lastInsertRowid)}`;
  }

  /**
   * 读取媒体元数据与压缩字节。
   * @param {string} key image_key
   * @returns {{id:number, mime:string, bytes:Buffer, originalSize:number} | null}
   */
  get(key) {
    const id = parseMediaKey(key);
    if (id == null) return null;
    const row = this.db
      .prepare('SELECT id, mime, bytes, original_size FROM catalog_media WHERE id = ?')
      .get(id);
    if (!row) return null;
    return { id: Number(row.id), mime: row.mime, bytes: row.bytes, originalSize: Number(row.original_size) };
  }

  /**
   * 解压媒体字节，返回原始图片 Buffer。
   * @param {string} key image_key
   * @returns {Promise<Buffer | null>}
   */
  async readOriginal(key) {
    const rec = this.get(key);
    if (!rec) return null;
    return decompressImage(rec.bytes);
  }
}

/** 从 image_key 解析媒体 id；非法返回 null。 */
export function parseMediaKey(key) {
  if (typeof key !== 'string' || !key.startsWith('media:')) return null;
  const id = Number(key.slice(6));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// ============================================================================
// 商品发布服务（FR-02）
// ============================================================================

/**
 * 商品发布服务：校验输入、自动压缩并存储图片，调用数据层在 SQLite 事务内
 * 原子写入商品、库存与图片关联。EnrollmentTicket 语义：已认证卖家会话。
 */
export class CatalogPublishService {
  /**
   * @param {{db:object, mediaStore?:MediaStore}} deps
   */
  constructor({ db, mediaStore } = {}) {
    if (!db) throw new Error('CatalogPublishService 需要 node:sqlite 数据库实例');
    this.db = db;
    this.mediaStore = mediaStore || new MediaStore(db);
  }

  /**
   * 校验发布输入（不含图片），返回整数分价格。
   * @param {object} input {title, description, condition, price, campus}
   * @returns {{ok:true, cents:number, normalized:object} | {ok:false, error:string}}
   */
  validatePublishInput(input) {
    if (!input || typeof input !== 'object') return { ok: false, error: '发布输入无效' };
    const title = (input.title ?? '').trim();
    if (!title) return { ok: false, error: '标题不能为空' };
    if (title.length > TITLE_MAX) return { ok: false, error: `标题不得超过 ${TITLE_MAX} 字` };
    const description = (input.description ?? '').trim();
    if (description.length > DESCRIPTION_MAX) return { ok: false, error: `描述不得超过 ${DESCRIPTION_MAX} 字` };
    const campus = (input.campus ?? '').trim();
    if (!campus) return { ok: false, error: '校区不能为空' };
    if (campus.length > CAMPUS_MAX) return { ok: false, error: `校区不得超过 ${CAMPUS_MAX} 字` };
    if (!Object.values(CONDITION).includes(input.condition)) {
      return { ok: false, error: '成色不合法' };
    }
    let cents;
    try {
      cents = yuanToCents(input.price);
    } catch (e) {
      return { ok: false, error: e.message };
    }
    if (cents <= 0) return { ok: false, error: '价格必须大于 0' };
    return { ok: true, cents, normalized: { title, description, condition: input.condition, campus } };
  }

  /**
   * 发布商品：校验 → 压缩并存储图片 → 数据层事务落库。
   * @param {object} params
   * @param {{id:number}} params.seller 已认证卖家（EnrollmentTicket）
   * @param {object} params.input 发布输入
   * @param {Array<{buffer:Buffer, mime:string, size?:number}>} [params.images]
   * @param {string} [params.category] 分类
   * @param {string} [params.dept] 院系
   * @returns {Promise<{ok:boolean, product?:object, imageKeys?:string[], error?:string}>}
   */
  async publish({ seller, input, images = [], category, dept } = {}) {
    if (!seller || !Number.isInteger(seller.id)) {
      return { ok: false, error: '需要已认证卖家会话（EnrollmentTicket）' };
    }
    const v = this.validatePublishInput(input);
    if (!v.ok) return { ok: false, error: v.error };
    if (!Array.isArray(images)) return { ok: false, error: '图片必须为数组' };
    if (images.length > MAX_IMAGES) {
      return { ok: false, error: `一次最多上传 ${MAX_IMAGES} 张图片` };
    }
    for (const img of images) {
      const r = validateImage(img);
      if (!r.ok) return { ok: false, error: r.error };
    }

    // 先存储媒体（若后续落库失败，回滚清理孤儿媒体，保证一致性）。
    const storedKeys = [];
    const storedIds = [];
    try {
      for (const img of images) {
        const key = await this.mediaStore.store(img);
        storedKeys.push(key);
        storedIds.push(parseMediaKey(key));
      }

      const imageRefs = storedKeys.map((key, i) => ({
        key,
        size: images[i].buffer.length, // 原始大小，供审计与 size_bytes 落库
      }));

      const product = createProduct(this.db, {
        sellerId: seller.id,
        title: v.normalized.title,
        description: v.normalized.description,
        condition: v.normalized.condition,
        category: category ?? '',
        dept: dept ?? '',
        campus: v.normalized.campus,
        priceCents: v.cents,
        images: imageRefs,
        status: PRODUCT_STATUS.PENDING,
      });

      return { ok: true, product, imageKeys: storedKeys };
    } catch (e) {
      // 清理孤儿媒体（有界回退，非破坏性；不影响业务数据）。
      for (const id of storedIds) {
        try {
          this.db.prepare('DELETE FROM catalog_media WHERE id = ?').run(id);
        } catch { /* 忽略清理异常 */ }
      }
      return { ok: false, error: e.message };
    }
  }

  /**
   * 获取商品详情（含图片键）。
   * @param {number} productId
   * @returns {object|null}
   */
  getProduct(productId) {
    return getProduct(this.db, productId);
  }
}

// ============================================================================
// 便捷函数（与数据层风格一致，便于直接调用与测试）
// ============================================================================

/**
 * 发布商品（FR-02）——顶部入口，等价于 new CatalogPublishService({db}).publish(...)。
 * @param {object} db node:sqlite DatabaseSync 实例
 * @param {object} args 见 CatalogPublishService#publish
 * @returns {Promise<object>}
 */
export function publishProduct(db, args) {
  return new CatalogPublishService({ db }).publish(args);
}

/** 金额元字符串展示（仅展示，不参与运算，NFR-02）。 */
export const centsToYuan = formatCents;

// ============================================================================
// 汇总导出
// ============================================================================

export default {
  CONDITION,
  CONDITION_LABELS,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  IMAGE_MIME_ALLOWLIST,
  TITLE_MAX,
  DESCRIPTION_MAX,
  CAMPUS_MAX,
  compressImage,
  decompressImage,
  validateImage,
  ensureMediaTable,
  MediaStore,
  parseMediaKey,
  CatalogPublishService,
  publishProduct,
  centsToYuan,
};

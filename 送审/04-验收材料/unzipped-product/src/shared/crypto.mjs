// src/shared/crypto.mjs
// 敏感字段加密（NFR-04）与会话令牌签名（FR-01 无状态令牌）。
// 学号、手机号等敏感字段加密存储，接口响应不得原样返回。
// 使用 node:crypto AES-256-GCM 加密；学号额外计算 HMAC 用于唯一性约束与登录查找。

import crypto from 'node:crypto';

const DEFAULT_KEY = 'campus-market-dev-key-32bytes!!!!!!'; // 开发默认，生产须以环境变量覆盖

function getEncKey() {
  const key = process.env.ENCRYPTION_KEY || DEFAULT_KEY;
  // 派生 32 字节密钥
  return crypto.createHash('sha256').update(key).digest();
}

function getHmacKey() {
  const key = process.env.HMAC_KEY || DEFAULT_KEY;
  return crypto.createHash('sha256').update('hmac:' + key).digest();
}

/** AES-256-GCM 加密，返回 base64(iv).base64(tag).base64(ciphertext)。 */
export function encryptField(plain) {
  if (plain == null || plain === '') return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64url'), tag.toString('base64url'), enc.toString('base64url')].join('.');
}

/** 解密 encryptField 的输出。 */
export function decryptField(token) {
  if (token == null || token === '') return token;
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('非法加密字段');
  const [ivB64, tagB64, encB64] = parts;
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    getEncKey(),
    Buffer.from(ivB64, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(encB64, 'base64url')),
    decipher.final(),
  ]);
  return plain.toString('utf8');
}

/** 学号/手机号的不可逆哈希，用于唯一性约束与等值查找。 */
export function hashField(value) {
  return crypto.createHmac('sha256', getHmacKey()).update(String(value)).digest('hex');
}

/** 签发带 HMAC 签名的无状态会话令牌：base64url(payload).signature。 */
export function signToken(payload, ttlMs) {
  const body = {
    ...payload,
    exp: Date.now() + (ttlMs ?? 7 * 24 * 60 * 60 * 1000),
  };
  const encoded = Buffer.from(JSON.stringify(body)).toString('base64url');
  const sig = crypto.createHmac('sha256', getHmacKey()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

/** 校验并解析令牌；签名错误或过期返回 null。 */
export function verifyToken(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', getHmacKey()).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let body;
  try {
    body = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof body.exp !== 'number' || body.exp < Date.now()) return null;
  return body;
}

/** 生成随机不透明令牌（用于支付回调令牌 / 刷新令牌）。 */
export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

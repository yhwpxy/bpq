/**
 * PII 字段加密（NFR-04 持久化侧）。
 *
 * - `users.student_id_enc` / `phone_enc`：AES-256-GCM，随机 12 字节 IV，密文格式 `v1:<base64url(iv|tag|ciphertext)>`；
 *   密钥由 `PII_ENCRYPTION_KEY` 经 HKDF-SHA256 派生（加密与检索哈希使用不同派生密钥）；
 * - `student_id_hash` / `phone_hash`：基于派生 HMAC 密钥的确定性 HMAC-SHA256 十六进制，用于登录查找与唯一绑定；
 * - 与 `src/auth/pii.mjs` 的密文/哈希格式保持字节级兼容，便于认证服务与数据层共用同一 users 表；
 * - 数据库文件与 -wal 中不落学号/手机号明文，只落密文、哈希与掩码。
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { loadConfig } from '../shared/config.mjs';
import { maskPhone, maskStudentId } from '../shared/redaction.mjs';

export const PII_CIPHER_VERSION = 'v1';
export const PII_CIPHER_PREFIX = `${PII_CIPHER_VERSION}:`;

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const HKDF_SALT = Buffer.from('campus-market-pii-salt-v1', 'utf8');
const ENC_INFO = 'campus-market-pii-enc-v1';
const HASH_INFO = 'campus-market-pii-hash-v1';
/* 兼容回退：另一实现（scoped AAD 派生）写出的密文仍可解密（仅用于读取，不用于写出）。 */
const LEGACY_SALT = Buffer.from('campus-market:pii:salt:v1', 'utf8');
const LEGACY_INFO = 'campus-market:pii:keys:v1';
const LEGACY_AAD = Buffer.from('campus-market:pii:v1', 'utf8');

function deriveHkdf(material, salt, info, length = KEY_BYTES) {
  return Buffer.from(hkdfSync('sha256', material, salt, Buffer.from(info, 'utf8'), length));
}

/** 从 config / 字符串 / Buffer 中取出密钥原文。 */
export function resolvePiiKeyMaterial(input) {
  let raw;
  if (typeof input === 'string' || Buffer.isBuffer(input)) {
    raw = input;
  } else if (input && typeof input === 'object') {
    raw = input.piiEncryptionKey ?? input.piiKey ?? input.key;
  } else if (input === undefined || input === null) {
    raw = loadConfig(process.env).piiEncryptionKey;
  }
  if (Buffer.isBuffer(raw)) return raw.length > 0 ? raw : null;
  if (typeof raw === 'string' && raw.length > 0) return Buffer.from(raw, 'utf8');
  return null;
}

function normalizePhoneText(phone) {
  return String(phone ?? '').replace(/[\s-]/g, '');
}

function piiError(message) {
  const error = new Error(message);
  error.code = 'ERR_PII_DECRYPT_FAILED';
  return error;
}

function tryDecryptPayload(key, aad, iv, tag, ciphertext) {
  const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * 创建 PII 加解密/哈希器。
 * @param {string | Buffer | { piiEncryptionKey?: string, key?: string }} [configOrKey]
 */
export function createPiiCipher(configOrKey) {
  const material = resolvePiiKeyMaterial(configOrKey) ?? Buffer.from(loadConfig(process.env).piiEncryptionKey, 'utf8');
  const encKey = deriveHkdf(material, HKDF_SALT, ENC_INFO);
  const hashKey = deriveHkdf(material, HKDF_SALT, HASH_INFO);
  const legacyKeys = deriveHkdf(material, LEGACY_SALT, LEGACY_INFO, 64);
  const legacyEncKey = legacyKeys.subarray(0, 32);

  /** 加密：返回 `v1:` + base64url(iv[12] | tag[16] | ciphertext)。 */
  function encrypt(plaintext) {
    if (plaintext === null || plaintext === undefined) throw new TypeError('encrypt 需要非空明文');
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, encKey, iv, { authTagLength: TAG_BYTES });
    const ciphertext = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${PII_CIPHER_PREFIX}${Buffer.concat([iv, tag, ciphertext]).toString('base64url')}`;
  }

  /** 解密：优先本模块/auth 格式；失败时尝试兼容格式；错误信息不包含密文或明文。 */
  function decrypt(token) {
    if (typeof token !== 'string' || !token.startsWith(PII_CIPHER_PREFIX)) {
      throw piiError('密文格式不合法：缺少版本前缀');
    }
    const raw = Buffer.from(token.slice(PII_CIPHER_PREFIX.length), 'base64url');
    if (raw.length < IV_BYTES + TAG_BYTES) throw piiError('密文长度不合法');
    const iv = raw.subarray(0, IV_BYTES);
    const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
    for (const [key, aad] of [[encKey, null], [legacyEncKey, LEGACY_AAD]]) {
      try {
        return tryDecryptPayload(key, aad, iv, tag, ciphertext);
      } catch { /* 尝试下一种密钥派生 */ }
    }
    throw piiError('密文校验失败');
  }

  /** 使用派生 HMAC 密钥（Buffer）直接签名；不能把 Buffer 传给只接受字符串密钥的辅助函数。 */
  function hmac(text) {
    return createHmac('sha256', hashKey).update(String(text ?? ''), 'utf8').digest('hex');
  }

  /** 通用确定性 HMAC 哈希：hash(scope, value) 带作用域；hash(value) 直接哈希。 */
  function hash(scopeOrValue, maybeValue) {
    if (maybeValue === undefined) return hmac(scopeOrValue ?? '');
    return hmac(`${String(scopeOrValue)}\u0000${String(maybeValue ?? '')}`);
  }

  /** 学号哈希：与认证服务 `hashPii(studentId, key)` 兼容（trim 后直接 HMAC）。 */
  function hashStudentId(studentId) {
    const text = String(studentId ?? '').trim();
    if (!text) throw new TypeError('hashStudentId 需要非空学号');
    return hmac(text);
  }

  /** 手机号哈希：规范化为纯数字后直接 HMAC（空值返回 null）。 */
  function hashPhone(phone) {
    const digits = normalizePhoneText(phone);
    if (!digits) return null;
    return hmac(digits);
  }

  function encryptStudentId(studentId) {
    const text = String(studentId ?? '').trim();
    if (!text) throw new TypeError('encryptStudentId 需要非空学号');
    return encrypt(text);
  }

  function decryptStudentId(token) {
    return decrypt(token);
  }

  function encryptPhone(phone) {
    const digits = normalizePhoneText(phone);
    if (!digits) throw new TypeError('encryptPhone 需要非空手机号');
    return encrypt(digits);
  }

  function decryptPhone(token) {
    return decrypt(token);
  }

  return Object.freeze({
    version: PII_CIPHER_VERSION,
    prefix: PII_CIPHER_PREFIX,
    encrypt,
    decrypt,
    hash,
    hashStudentId,
    hashPhone,
    encryptStudentId,
    decryptStudentId,
    encryptPhone,
    decryptPhone,
    maskStudentId,
    maskPhone,
  });
}

function asCipher(keyOrCipher) {
  if (keyOrCipher && typeof keyOrCipher.encrypt === 'function' && typeof keyOrCipher.decrypt === 'function'
    && typeof keyOrCipher.hashStudentId === 'function') {
    return keyOrCipher;
  }
  return createPiiCipher(keyOrCipher);
}

/** 是否带 `v1:` 版本前缀的密文。 */
export function isEncryptedPii(value) {
  return typeof value === 'string' && value.startsWith(PII_CIPHER_PREFIX);
}

export function encryptPii(plaintext, keyOrCipher) {
  return asCipher(keyOrCipher).encrypt(plaintext);
}

export function decryptPii(token, keyOrCipher) {
  return asCipher(keyOrCipher).decrypt(token);
}

export function hashStudentId(studentId, keyOrCipher) {
  return asCipher(keyOrCipher).hashStudentId(studentId);
}

export function hashPhone(phone, keyOrCipher) {
  return asCipher(keyOrCipher).hashPhone(phone);
}

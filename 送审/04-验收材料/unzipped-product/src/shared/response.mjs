// src/shared/response.mjs
// 统一 HTTP 响应封装契约：所有接口返回一致的信封结构。
// { ok: boolean, code, data | error }，越权/校验失败等统一映射状态码。
// 敏感字段（学号、手机号）不得在响应中原样返回（NFR-04）。

import { AppError } from './errors.mjs';
import { ErrorCode, HttpStatusForErrorCode, ErrorMessage } from './error-code.mjs';

/** 成功响应封装。 */
export function ok(data, meta = null) {
  const body = { ok: true, code: 0, data };
  if (meta) body.meta = meta;
  return body;
}

/** 失败响应封装，输入 AppError 或 DomainError 或裸 Error。 */
export function fail(err) {
  if (err instanceof AppError) {
    return {
      ok: false,
      code: err.code,
      statusCode: err.statusCode,
      error: err.message,
      details: err.details,
    };
  }
  if (err && typeof err.code === 'number') {
    // DomainError（error-code.mjs）
    const status = HttpStatusForErrorCode[err.code] ?? 500;
    return { ok: false, code: err.code, statusCode: status, error: err.message };
  }
  return { ok: false, code: ErrorCode.INVALID_ARGUMENT, statusCode: 500, error: String(err?.message ?? err) };
}

/**
 * 将 AppError 映射为 HTTP 响应对象（供 Node http 处理）。
 * 越权 FORBIDDEN -> 403，并交由调用方记录审计。
 */
export function toHttpResponse(err) {
  const body = fail(err);
  return {
    status: body.statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  };
}

/** 序列化并写入 HTTP 响应（Node http.ServerResponse）。 */
export function sendJson(res, status, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(text);
}

export { ErrorCode, ErrorMessage, HttpStatusForErrorCode };

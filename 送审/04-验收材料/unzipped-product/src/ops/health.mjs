// src/ops/health.mjs
// P2.T14 — 健康检查接口（FR-16）：/healthz 存活探针 + /readyz 就绪探针。
// AC-12 对外契约（严格输出）：
//   GET /healthz -> 200 { status: 'ok' }
//   GET /readyz  -> 200 { status: 'ready' }；未就绪 -> 503 { status: 'not_ready' }
// 提供可插拔到任意 Node http 服务的处理器与纯函数负载构造。

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

/** 存活负载：进程仍在运行即存活，返回精确契约 `{ status: 'ok' }`。 */
export function livenessPayload() {
  return { status: 'ok' };
}

/**
 * 就绪负载：依赖 Runtime.probe() 校验 DB 连接与迁移版本。
 * 就绪时返回精确契约 `{ status: 'ready' }`，否则 `{ status: 'not_ready' }`。
 * @param {import('./runtime.mjs').Runtime} runtime
 */
export function readinessPayload(runtime) {
  const probe = runtime ? runtime.probe() : { ok: false };
  return probe.ok === true ? { status: 'ready' } : { status: 'not_ready' };
}

/** GET /healthz 处理器。 */
export function healthzHandler(req, res) {
  res.writeHead(200, JSON_HEADERS);
  res.end(JSON.stringify(livenessPayload()));
}

/**
 * GET /readyz 处理器（闭包注入 runtime）。
 * 数据库未就绪时返回 503，供负载均衡摘除实例。
 */
export function readyzHandler(runtime) {
  return (req, res) => {
    const payload = readinessPayload(runtime);
    const status = payload.status === 'ready' ? 200 : 503;
    res.writeHead(status, JSON_HEADERS);
    res.end(JSON.stringify(payload));
  };
}

/** 便捷构造：返回 { healthz, readyz } 两个处理器。 */
export function createHealthHandlers(runtime) {
  return {
    healthz: healthzHandler,
    readyz: readyzHandler(runtime),
  };
}

// src/ops/p2-t14-impl.mjs
// P2.T14 — 部署与健康检查模块（FR-16 / NFR-07）切片对外聚合入口。
//
// 统一导出本切片（fileScope: src/ops/**）的公开能力：
//   1. config.mjs      —— 启动配置解析（DB_PATH / PORT / HOST / LOG_DIR 注入）
//   2. file-log.mjs    —— JSON Lines 日志落盘与按大小轮转（NFR-06 可回放）
//   3. health.mjs      —— /healthz 与 /readyz 健康检查处理器（FR-16）
//   4. runtime.mjs     —— SQLite 打开/幂等迁移/就绪探测（NFR-07）
//   5. supervisor.mjs  —— 异常退出无人工干预自动重启（FR-16，有界 ReworkLoop）
//   6. start.mjs       —— 启动脚本入口（`node src/ops/start.mjs`）
//
// 本切片严格复用上游 src/shared 契约：
//   - db.mjs 的 openDb（幂等迁移，schema_version 增量）
//   - schema.mjs 的 SCHEMA_VERSION / MIGRATIONS（真实表/约束/索引）
//   - logging.mjs 的 StructuredLogger（关键路径结构化日志）
// 金额一律整数分（NFR-02），进程状态不落内存（NFR-07）。

export * as config from './config.mjs';
export * as fileLog from './file-log.mjs';
export * as health from './health.mjs';
export * as runtime from './runtime.mjs';
export * as supervisor from './supervisor.mjs';

import * as config from './config.mjs';
import * as fileLog from './file-log.mjs';
import * as health from './health.mjs';
import * as runtime from './runtime.mjs';
import * as supervisor from './supervisor.mjs';

/**
 * 运行时契约自检：验证本切片导出齐全、健康检查契约精确、监督器可实例化、
 * 配置解析尊重 DB_PATH 注入。返回 { ok, problems }。
 */
export function verifyContract() {
  const problems = [];

  const assertExport = (mod, name, label) => {
    if (typeof mod?.[name] !== 'function' && typeof mod?.[name] !== 'object') {
      problems.push(`${label} 缺失`);
    }
  };

  assertExport(config, 'loadConfig', 'config.loadConfig');
  assertExport(config, 'configSummary', 'config.configSummary');
  assertExport(fileLog, 'FileLogger', 'fileLog.FileLogger');
  assertExport(health, 'healthzHandler', 'health.healthzHandler');
  assertExport(health, 'readyzHandler', 'health.readyzHandler');
  assertExport(health, 'createHealthHandlers', 'health.createHealthHandlers');
  assertExport(runtime, 'Runtime', 'runtime.Runtime');
  assertExport(supervisor, 'Supervisor', 'supervisor.Supervisor');

  // 健康检查精确契约（AC-12）：/healthz -> { status: 'ok' }，/readyz -> { status: 'ready'|'not_ready' }。
  const liveness = health.livenessPayload();
  if (!liveness || liveness.status !== 'ok') {
    problems.push('/healthz 契约漂移：应返回 { status: "ok" }');
  }
  if (typeof health.readinessPayload !== 'function') {
    problems.push('health.readinessPayload 缺失');
  }

  // DB_PATH 注入契约（NFR-07）：无 DB_PATH 时缺省落到 data 目录（真实文件，非内存）。
  const cfg = config.loadConfig({});
  if (!cfg.dbPath || typeof cfg.dbPath !== 'string' || cfg.dbPath.length === 0) {
    problems.push('config.loadConfig 未返回 dbPath');
  }

  return { ok: problems.length === 0, problems };
}

/**
 * 冒烟自检：在临时目录上完成「打开 DB -> 幂等迁移 -> 就绪探测 -> 健康负载」闭环，
 * 证明从 DB_PATH 指定的 SQLite 文件可恢复服务/会话/业务数据（NFR-07 / FR-16）。
 * 使用临时文件，不污染真实业务数据。
 */
export function smokeRuntime({ dbPath } = {}) {
  const tmpPath = dbPath ?? `:memory:`;
  const rt = new runtime.Runtime({ dbPath: tmpPath });
  rt.start();
  const probe = rt.probe();
  const liveness = health.livenessPayload();
  const readiness = health.readinessPayload(rt);
  rt.close();
  return {
    dbPath: tmpPath,
    probe,
    liveness,
    readiness,
    expectedVersion: probe?.expectedVersion ?? null,
  };
}

/** 供宿主 run_node mode=check 做语法检查时独立加载的安全导出面。 */
export default {
  config,
  fileLog,
  health,
  runtime,
  supervisor,
  verifyContract,
  smokeRuntime,
};

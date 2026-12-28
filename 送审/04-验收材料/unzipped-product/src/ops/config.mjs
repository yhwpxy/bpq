// src/ops/config.mjs
// P2.T14 — 部署配置解析（FR-16 / NFR-07）
// 从环境变量读取运行参数，提供缺省值。所有路径以 DB_PATH / LOG_DIR 显式注入。

import path from 'node:path';

const DEFAULTS = Object.freeze({
  PORT: 3000,
  HOST: '0.0.0.0',
  LOG_FILE: 'campus-market.log',
  MAX_RESTARTS: 10,
  RESTART_BACKOFF_MS: 500,
  RESTART_MAX_BACKOFF_MS: 10000,
  RESTART_WINDOW_MS: 60000,
});

/**
 * 解析运行配置。env 可注入以便测试。
 * @returns {{dbPath:string, port:number, host:string, logDir:string, logFile:string,
 *            serverEntry:string|null, maxRestarts:number, baseBackoffMs:number,
 *            maxBackoffMs:number, restartWindowMs:number, env:object}}
 */
export function loadConfig(env = process.env) {
  const cwd = process.cwd();
  return {
    // 数据库文件路径：必须由 DB_PATH 指定（NFR-07），缺省落到项目 data 目录。
    dbPath: env.DB_PATH || path.join(cwd, 'data', 'campus-market.sqlite'),
    port: Number(env.PORT) || DEFAULTS.PORT,
    host: env.HOST || DEFAULTS.HOST,
    logDir: env.LOG_DIR || path.join(cwd, 'logs'),
    logFile: env.LOG_FILE || DEFAULTS.LOG_FILE,
    // 由 start.mjs 解析为 src/web/server.mjs 的绝对路径。
    serverEntry: env.SERVER_ENTRY || null,
    maxRestarts: Number(env.MAX_RESTARTS) || DEFAULTS.MAX_RESTARTS,
    baseBackoffMs: Number(env.RESTART_BACKOFF_MS) || DEFAULTS.RESTART_BACKOFF_MS,
    maxBackoffMs: Number(env.RESTART_MAX_BACKOFF_MS) || DEFAULTS.RESTART_MAX_BACKOFF_MS,
    restartWindowMs: Number(env.RESTART_WINDOW_MS) || DEFAULTS.RESTART_WINDOW_MS,
    // 透传给子进程的完整环境（含 DB_PATH / PORT / HOST 等）。
    env: { ...env },
  };
}

/** 生成一条用于日志/审计的配置摘要（脱敏，不含密钥）。 */
export function configSummary(cfg) {
  return {
    dbPath: cfg.dbPath,
    port: cfg.port,
    host: cfg.host,
    logDir: cfg.logDir,
    logFile: cfg.logFile,
    serverEntry: cfg.serverEntry,
    maxRestarts: cfg.maxRestarts,
  };
}

// src/ops/start.mjs
// P2.T14 — 启动脚本入口（FR-16）：`node src/ops/start.mjs` 拉起监督器，
// 监督器 spawn src/web/server.mjs，崩溃后无人工干预自动重启，并从 DB_PATH 恢复数据。
//
// 用法：
//   DB_PATH=/tmp/market.sqlite PORT=3000 node src/ops/start.mjs
// 可通过 SERVER_ENTRY 覆盖子进程入口（默认 src/web/server.mjs）。

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig, configSummary } from './config.mjs';
import { FileLogger } from './file-log.mjs';
import { Supervisor } from './supervisor.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveServerEntry(cfg) {
  if (cfg.serverEntry) return path.resolve(cfg.serverEntry);
  // 默认目标：src/web/server.mjs（由 Web 切片交付）。
  return path.join(__dirname, '..', 'web', 'server.mjs');
}

function main() {
  const cfg = loadConfig();
  const logger = new FileLogger({ dir: cfg.logDir, file: cfg.logFile });

  logger.write(JSON.stringify({
    ts: new Date().toISOString(),
    level: 'info',
    event: 'boot.start',
    config: configSummary(cfg),
  }));

  const entry = resolveServerEntry(cfg);
  const supervisor = new Supervisor({
    entry,
    cwd: process.cwd(),
    env: cfg.env,
    logger,
    maxRestarts: cfg.maxRestarts,
    baseBackoffMs: cfg.baseBackoffMs,
    maxBackoffMs: cfg.maxBackoffMs,
    restartWindowMs: cfg.restartWindowMs,
  });

  const shutdown = () => {
    logger.write(JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      event: 'boot.shutdown',
    }));
    supervisor.stop();
    // 给子进程一点时间优雅退出后，父进程再退出。
    setTimeout(() => process.exit(0), 500);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  supervisor.start();
}

// 仅当作为主模块直接运行时启动（可被 import 而不产生副作用）。
const invokedDirectly =
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main();
}

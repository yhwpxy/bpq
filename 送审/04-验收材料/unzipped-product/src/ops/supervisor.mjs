// src/ops/supervisor.mjs
// P2.T14 — 进程监督器（FR-16）：异常退出后无人工干预自动重启，带退避与重启窗口限流。
// 父进程监督一个子进程（默认 src/web/server.mjs），子进程崩溃后按指数退避重启。

import { spawn } from 'node:child_process';

export class Supervisor {
  /**
   * @param {{
   *   entry:string, cwd?:string, env?:object,
   *   logger?:{write:(line:string)=>any},
   *   maxRestarts?:number, baseBackoffMs?:number, maxBackoffMs?:number, restartWindowMs?:number
   * }} opts
   */
  constructor({
    entry,
    cwd,
    env,
    logger,
    maxRestarts = 10,
    baseBackoffMs = 500,
    maxBackoffMs = 10000,
    restartWindowMs = 60000,
  }) {
    if (!entry) throw new Error('Supervisor 缺少 entry（子进程入口）');
    this.entry = entry;
    this.cwd = cwd ?? process.cwd();
    this.env = env ?? process.env;
    this.logger = logger ?? { write: (line) => process.stdout.write(line + '\n') };
    this.maxRestarts = maxRestarts;
    this.baseBackoffMs = baseBackoffMs;
    this.maxBackoffMs = maxBackoffMs;
    this.restartWindowMs = restartWindowMs;

    this.child = null;
    this.stopping = false;
    this.restartCount = 0;
    this.windowStart = 0;
    this.backoffTimer = null;
  }

  _log(line) {
    this.logger.write(JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      event: 'supervisor',
      ...line,
    }));
  }

  /** 启动监督循环（首次拉起子进程）。 */
  start() {
    this.stopping = false;
    this._spawn();
  }

  _spawn() {
    this._log({ action: 'spawn', entry: this.entry });
    const child = spawn(process.execPath, [this.entry], {
      cwd: this.cwd,
      env: this.env,
      stdio: 'inherit',
    });
    this.child = child;

    child.on('error', (err) => {
      this._log({ action: 'spawn_error', error: String(err?.message ?? err) });
    });

    child.on('exit', (code, signal) => {
      this.child = null;
      this._log({ action: 'exit', code, signal });
      if (this.stopping) return;
      this._maybeRestart(code);
    });
  }

  /**
   * 崩溃（非零退出码或收到信号）时按指数退避重启；
   * 正常退出（code===0）则不重启。
   */
  _maybeRestart(code) {
    const crashed = code !== 0 || code === null;
    if (!crashed) {
      this._log({ action: 'clean_exit', code });
      return;
    }

    const now = Date.now();
    // 重启窗口滑动：超出窗口重置计数。
    if (this.windowStart === 0 || now - this.windowStart > this.restartWindowMs) {
      this.windowStart = now;
      this.restartCount = 0;
    }
    this.restartCount += 1;

    if (this.restartCount > this.maxRestarts) {
      this._log({ action: 'restart_limit_reached', restarts: this.restartCount, level: 'error' });
      return;
    }

    // 指数退避：base * 2^(n-1)，封顶 maxBackoffMs。
    const backoff = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * Math.pow(2, this.restartCount - 1)
    );
    this._log({ action: 'restart_scheduled', restarts: this.restartCount, backoffMs: backoff });

    this.backoffTimer = setTimeout(() => {
      if (!this.stopping) this._spawn();
    }, backoff);
  }

  /** 优雅停止：向子进程发 SIGTERM，清空退避计时器。 */
  stop() {
    this.stopping = true;
    if (this.backoffTimer) {
      clearTimeout(this.backoffTimer);
      this.backoffTimer = null;
    }
    if (this.child && this.child.pid) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        /* 已退出 */
      }
    }
    this._log({ action: 'stop' });
  }
}

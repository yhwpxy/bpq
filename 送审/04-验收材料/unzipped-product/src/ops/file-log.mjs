// src/ops/file-log.mjs
// P2.T14 — 日志落盘（FR-16 / NFR-06）：JSON Lines 追加写盘，支持按大小轮转。
// 兼容 src/shared/logging.mjs 的 sink 接口（(line)=>void）。

import { mkdirSync, existsSync, statSync, renameSync, appendFileSync } from 'node:fs';
import path from 'node:path';

export class FileLogger {
  /**
   * @param {{dir?:string, file?:string, maxBytes?:number}} opts
   */
  constructor({ dir, file, maxBytes = 10 * 1024 * 1024 } = {}) {
    this.dir = dir || path.join(process.cwd(), 'logs');
    this.file = file || 'campus-market.log';
    this.maxBytes = maxBytes;
    mkdirSync(this.dir, { recursive: true });
  }

  _filePath() {
    return path.join(this.dir, this.file);
  }

  /** 追加一行（JSON Lines），返回写入的内容。 */
  write(line) {
    this._rotateIfNeeded();
    appendFileSync(this._filePath(), String(line) + '\n');
    return line;
  }

  /** 返回可注入 StructuredLogger 的 sink。 */
  sink() {
    return (line) => this.write(line);
  }

  /** 超过 maxBytes 时重命名为带时间戳的归档文件。 */
  _rotateIfNeeded() {
    const fp = this._filePath();
    if (!existsSync(fp)) return;
    const size = statSync(fp).size;
    if (size < this.maxBytes) return;
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const archive = `${fp}.${ts}`;
    try {
      renameSync(fp, archive);
    } catch {
      /* 轮转失败不阻断日志写入 */
    }
  }
}

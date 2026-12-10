import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {isAbsolute, join, relative, resolve, sep, win32} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {OrchestratorError} from '../shared/errors.ts';
import type {GoalSpec, GraphNode, NodeAttemptRecord} from '../shared/types.ts';

export interface ProductTaskSummary {
  nodeId: string;
  code: string;
  title: string;
  status: string;
  executorKind: string;
  gateCommand?: string;
}

export interface ProductAcResult {
  id: string;
  criterion: string;
  status: 'passed' | 'failed' | 'unverified';
  nodeCode?: string;
  gateCommand?: string;
  evidence?: string;
}

export interface ProductManifest {
  workflowId: string;
  workflowCode?: string;
  workflowTitle: string;
  runId: string;
  versionNumber: number;
  versionLabel?: string;
  tasks: ProductTaskSummary[];
  acResults: ProductAcResult[];
  readmePath: string | null;
  startCommand: string | null;
  generatedAt: string;
  fileCount: number;
  totalBytes: number;
}

export interface ProductTreeNode {
  name: string;
  path: string;
  kind: 'file' | 'directory';
  size: number;
  children?: ProductTreeNode[];
}

export interface ProductFileContent {
  path: string;
  size: number;
  content: string;
  encoding: 'utf8';
}

export interface ProductListEntry {
  workflowId: string;
  workflowCode?: string;
  workflowTitle: string;
  runId: string;
  versionNumber: number;
  generatedAt: string;
  fileCount: number;
  totalBytes: number;
  acPassed: number;
  acTotal: number;
  readmePath: string | null;
  startCommand: string | null;
}

export interface SnapshotProductInput {
  workflowId: string;
  workflowCode?: string;
  workflowTitle: string;
  runId: string;
  versionNumber: number;
  versionLabel?: string;
  worktreePath: string;
  nodes: GraphNode[];
  attempts: NodeAttemptRecord[];
  goalSpec?: GoalSpec | null;
}

// 接线阶段可直接使用新增字段；旧的执行记录仍然可以读取。
type ProductAttempt = NodeAttemptRecord & {
  readonly gatePassed?: boolean | null;
  readonly gateOutput?: string | null;
};

const excludedNames = new Set([
  '.git', 'node_modules', '.orchestrator', '.DS_Store', '.env', 'secrets.json',
]);

function forbiddenPath(): never {
  throw new OrchestratorError('FORBIDDEN_PATH', '非法文件路径，禁止路径穿越', 400);
}

function validateId(id: string): void {
  if (!id || id === '.' || id.includes('..') || /[\\/\0:]/.test(id)) {
    forbiddenPath();
  }
}

function isDirectory(path: string): boolean {
  return lstatIfPresent(path)?.isDirectory() ?? false;
}

function ensureDirectory(path: string): void {
  const info = lstatIfPresent(path);
  if (info) {
    if (!info.isDirectory()) forbiddenPath();
  } else {
    mkdirSync(path, {recursive: true});
  }
}

function lstatIfPresent(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

function compareNames(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function excluded(name: string): boolean {
  return excludedNames.has(name) || name.startsWith('.env.') ||
    /\.sqlite(?:-wal|-shm)?$/i.test(name);
}

function collectFiles(tree: ProductTreeNode[]): ProductTreeNode[] {
  return tree.flatMap(node =>
    node.kind === 'file' ? [node] : collectFiles(node.children ?? []),
  );
}

function makeTree(root: string, prefix = ''): ProductTreeNode[] {
  return readdirSync(root, {withFileTypes: true})
    .filter(entry => entry.isFile() || entry.isDirectory())
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) ||
      compareNames(a.name, b.name))
    .map(entry => {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        const children = makeTree(join(root, entry.name), path);
        return {
          name: entry.name, path, kind: 'directory' as const,
          size: children.reduce((sum, child) => sum + child.size, 0), children,
        };
      }
      return {
        name: entry.name, path, kind: 'file' as const,
        size: lstatSync(join(root, entry.name)).size,
      };
    });
}

function buildAcResults(input: SnapshotProductInput, nodes: GraphNode[]): ProductAcResult[] {
  const latest = new Map<string, ProductAttempt>();
  for (const attempt of input.attempts) {
    if (attempt.runId !== input.runId) continue;
    const previous = latest.get(attempt.nodeId);
    if (!previous || attempt.attemptNumber > previous.attemptNumber ||
      (attempt.attemptNumber === previous.attemptNumber &&
        attempt.startedAt > previous.startedAt)) {
      latest.set(attempt.nodeId, attempt);
    }
  }
  return (input.goalSpec?.acceptanceCriteria ?? []).map(ac => {
    const direct = nodes.filter(node => node.id === ac.evidenceNodeId ||
      node.requirementRefs.includes(ac.id) || node.requirementRefs.includes(ac.code));
    const requirement = input.goalSpec?.requirements.find(item =>
      item.id === ac.requirementId || item.code === ac.requirementId,
    );
    const refs = [ac.requirementId, requirement?.id, requirement?.code]
      .filter((value): value is string => Boolean(value));
    const linked = direct.length ? direct : nodes.filter(node =>
      node.requirementRefs.some(ref => refs.includes(ref)),
    );
    const results = linked.map(node => {
      const attempt = latest.get(node.id);
      let status: ProductAcResult['status'] = 'unverified';
      if (node.status === 'failed' || attempt?.status === 'failed' ||
        attempt?.gatePassed === false) {
        status = 'failed';
      } else if (node.status === 'succeeded' && attempt?.status === 'succeeded' &&
        attempt.gatePassed === true) {
        status = 'passed';
      }
      return {node, attempt, status};
    });
    const status = results.some(result => result.status === 'failed') ? 'failed' :
      results.length && results.every(result => result.status === 'passed') ?
        'passed' : 'unverified';
    const evidence = results.map(({node, attempt}) => {
      const text = attempt?.gateOutput || attempt?.errorMessage || attempt?.outputSummary;
      return text ? `${node.code}: ${text}` : '';
    }).filter(Boolean).join('\n');
    const commands = [...new Set(linked.map(node => node.gateCommand).filter(Boolean))];
    return {
      id: ac.id,
      criterion: ac.label,
      status,
      nodeCode: linked.length ? linked.map(node => node.code).join(', ') : undefined,
      gateCommand: ac.verifyCommand || commands.join('\n') || undefined,
      evidence: evidence || undefined,
    };
  });
}

// 标准 IEEE CRC-32，与 ZIP 文件格式的校验算法一致。
const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

export class ProductManager {
  constructor(private readonly dataDir: string) {}

  snapshotRunProduct(input: SnapshotProductInput): ProductManifest {
    validateId(input.workflowId);
    validateId(input.runId);
    const source = resolve(input.worktreePath);
    if (!isDirectory(source)) {
      throw new OrchestratorError('NOT_FOUND', '产物工作目录不存在', 404);
    }
    const productsRoot = resolve(this.dataDir, 'products');
    const workflowDir = join(productsRoot, input.workflowId);
    const runDir = join(workflowDir, input.runId);
    const filesDir = join(runDir, 'files');
    // 禁止源目录位于快照目录内，避免重建快照时删除源文件。
    const sourceRelative = relative(runDir, source);
    if (!sourceRelative || (!sourceRelative.startsWith(`..${sep}`) &&
      sourceRelative !== '..' && !isAbsolute(sourceRelative))) forbiddenPath();
    for (const directory of [productsRoot, workflowDir, runDir, filesDir]) {
      ensureDirectory(directory);
    }
    rmSync(filesDir, {recursive: true});
    mkdirSync(filesDir);
    const copyDirectory = (from: string, to: string): void => {
      for (const entry of readdirSync(from, {withFileTypes: true})) {
        if (excluded(entry.name) || entry.isSymbolicLink()) continue;
        const sourcePath = join(from, entry.name);
        if (sourcePath === productsRoot) continue;
        const targetPath = join(to, entry.name);
        if (entry.isDirectory()) {
          mkdirSync(targetPath);
          copyDirectory(sourcePath, targetPath);
        } else if (entry.isFile()) {
          copyFileSync(sourcePath, targetPath);
        }
      }
    };
    copyDirectory(source, filesDir);
    const files = collectFiles(makeTree(filesDir));
    const readmePath = ['README.md', 'readme.md']
      .find(path => files.some(file => file.path === path)) ??
      files.find(file => file.name === 'README.md')?.path ?? null;
    let startCommand: string | null = null;
    for (const [path, command] of [
      ['package.json', 'npm start'],
      ['product/package.json', 'cd product && npm start'],
    ] as const) {
      if (!files.some(file => file.path === path)) continue;
      try {
        const pkg = JSON.parse(readFileSync(join(filesDir, path), 'utf8'));
        if (typeof pkg?.scripts?.start === 'string' && pkg.scripts.start.trim()) {
          startCommand = command;
          break;
        }
      } catch {
        // 无法解析的包配置不构成可用的启动命令。
      }
    }
    const nodes = input.nodes.filter(node =>
      !['start', 'done', 'phase_container', 'ghost'].includes(node.kind),
    );
    const manifest: ProductManifest = {
      workflowId: input.workflowId,
      workflowCode: input.workflowCode,
      workflowTitle: input.workflowTitle,
      runId: input.runId,
      versionNumber: input.versionNumber,
      versionLabel: input.versionLabel,
      tasks: nodes.map(node => ({
        nodeId: node.id, code: node.code, title: node.title, status: node.status,
        executorKind: node.executorKind, gateCommand: node.gateCommand ?? undefined,
      })),
      acResults: buildAcResults(input, nodes),
      readmePath,
      startCommand,
      generatedAt: new Date().toISOString(),
      fileCount: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    };
    const manifestPath = join(runDir, 'product-manifest.json');
    if (lstatIfPresent(manifestPath)?.isSymbolicLink()) forbiddenPath();
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    return manifest;
  }

  findRunProductDir(runId: string): string | null {
    validateId(runId);
    const root = resolve(this.dataDir, 'products');
    if (!isDirectory(root)) return null;
    for (const entry of readdirSync(root, {withFileTypes: true})
      .sort((a, b) => compareNames(a.name, b.name))) {
      if (!entry.isDirectory()) continue;
      const runDir = join(root, entry.name, runId);
      if (isDirectory(runDir)) return runDir;
    }
    return null;
  }

  getManifest(runId: string): ProductManifest {
    const directory = this.findRunProductDir(runId);
    const path = directory && join(directory, 'product-manifest.json');
    if (!path || !lstatIfPresent(path)?.isFile()) {
      throw new OrchestratorError('NOT_FOUND', '未找到该运行的产物记录', 404);
    }
    return JSON.parse(readFileSync(path, 'utf8')) as ProductManifest;
  }

  private getFilesDir(runId: string): string {
    const runDir = this.findRunProductDir(runId);
    if (!runDir) {
      throw new OrchestratorError('NOT_FOUND', '未找到该运行的产物记录', 404);
    }
    const filesDir = join(runDir, 'files');
    const info = lstatIfPresent(filesDir);
    if (info?.isSymbolicLink()) forbiddenPath();
    if (!info?.isDirectory()) {
      throw new OrchestratorError('NOT_FOUND', '未找到该运行的产物记录', 404);
    }
    return filesDir;
  }

  getTree(runId: string): {
    runId: string; workflowId: string; totalFiles: number;
    totalBytes: number; tree: ProductTreeNode[];
  } {
    const manifest = this.getManifest(runId);
    const tree = makeTree(this.getFilesDir(runId));
    const files = collectFiles(tree);
    return {
      runId, workflowId: manifest.workflowId, totalFiles: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0), tree,
    };
  }

  readFile(runId: string, relPath: string, maxBytes = 512 * 1024): ProductFileContent {
    if (!relPath || relPath.includes('..') || /[\\\0]/.test(relPath) ||
      isAbsolute(relPath) || win32.isAbsolute(relPath)) forbiddenPath();
    const root = this.getFilesDir(runId);
    const path = resolve(root, relPath);
    const normalized = relative(root, path);
    if (!normalized || normalized === '..' || normalized.startsWith(`..${sep}`) ||
      isAbsolute(normalized)) forbiddenPath();
    let current = root;
    for (const part of normalized.split(sep)) {
      current = join(current, part);
      if (lstatIfPresent(current)?.isSymbolicLink()) forbiddenPath();
    }
    const info = lstatIfPresent(path);
    if (!info?.isFile()) {
      throw new OrchestratorError('NOT_FOUND', '产物文件不存在', 404);
    }
    if (info.size > maxBytes) {
      throw new OrchestratorError(
        'VALIDATION_ERROR', '文件体积超过在线预览上限，请下载 ZIP 查看', 400,
      );
    }
    const buffer = readFileSync(path);
    let content: string;
    try {
      if (buffer.includes(0)) throw new Error('检测到二进制字节');
      content = new TextDecoder('utf-8', {fatal: true}).decode(buffer);
    } catch {
      throw new OrchestratorError('VALIDATION_ERROR', '仅支持查看文本类文件', 400);
    }
    return {path: normalized.split(sep).join('/'), size: buffer.length, content, encoding: 'utf8'};
  }

  buildZip(runId: string): {filename: string; buffer: Buffer} {
    const root = this.getFilesDir(runId);
    const files = collectFiles(makeTree(root));
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;
    let centralSize = 0;
    const zipLimit = (): never => {
      throw new OrchestratorError('VALIDATION_ERROR', '产物大小超过标准 ZIP 归档上限', 400);
    };
    if (files.length >= 0xffff) zipLimit();
    for (const file of files) {
      const name = Buffer.from(file.path, 'utf8');
      const content = readFileSync(join(root, file.path));
      const compressed = deflateRawSync(content);
      if (name.length > 0xffff || content.length >= 0xffffffff ||
        compressed.length >= 0xffffffff) zipLimit();
      const checksum = crc32(content);
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6);
      local.writeUInt16LE(8, 8);
      local.writeUInt16LE(0x0021, 12); // 有效的 DOS 日期：1980 年 1 月 1 日。
      local.writeUInt32LE(checksum, 14);
      local.writeUInt32LE(compressed.length, 18);
      local.writeUInt32LE(content.length, 22);
      local.writeUInt16LE(name.length, 26);
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x0800, 8);
      central.writeUInt16LE(8, 10);
      central.writeUInt16LE(0x0021, 14);
      central.writeUInt32LE(checksum, 16);
      central.writeUInt32LE(compressed.length, 20);
      central.writeUInt32LE(content.length, 24);
      central.writeUInt16LE(name.length, 28);
      central.writeUInt32LE(offset, 42);
      localParts.push(local, name, compressed);
      centralParts.push(central, name);
      offset += local.length + name.length + compressed.length;
      centralSize += central.length + name.length;
      if (offset >= 0xffffffff || centralSize >= 0xffffffff) zipLimit();
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    return {
      filename: `${runId}-product.zip`,
      buffer: Buffer.concat([...localParts, ...centralParts, end]),
    };
  }

  listProducts(): ProductListEntry[] {
    const root = resolve(this.dataDir, 'products');
    if (!isDirectory(root)) return [];
    const results: ProductListEntry[] = [];
    for (const workflow of readdirSync(root, {withFileTypes: true})) {
      if (!workflow.isDirectory()) continue;
      for (const run of readdirSync(join(root, workflow.name), {withFileTypes: true})) {
        if (!run.isDirectory()) continue;
        const path = join(root, workflow.name, run.name, 'product-manifest.json');
        if (!lstatIfPresent(path)?.isFile()) continue;
        const manifest = JSON.parse(readFileSync(path, 'utf8')) as ProductManifest;
        results.push({
          workflowId: manifest.workflowId, workflowCode: manifest.workflowCode,
          workflowTitle: manifest.workflowTitle, runId: manifest.runId,
          versionNumber: manifest.versionNumber, generatedAt: manifest.generatedAt,
          fileCount: manifest.fileCount, totalBytes: manifest.totalBytes,
          acPassed: manifest.acResults.filter(ac => ac.status === 'passed').length,
          acTotal: manifest.acResults.length,
          readmePath: manifest.readmePath, startCommand: manifest.startCommand,
        });
      }
    }
    return results.sort((a, b) => compareNames(b.generatedAt, a.generatedAt));
  }
}

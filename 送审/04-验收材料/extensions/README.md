# 扩展中心 · 真实 CLI 输出样例（2026-12-28 · 第十轮）

采集环境：本机工作台 `http://127.0.0.1:4190`（`dist/cli/bpq.cjs`，13 命令版，token 自动读取），
仓库根目录运行。共 8 个文件：

| 文件 | 命令 | 退出码 | 要点 |
| --- | --- | --- | --- |
| `extensions-list.txt` | `bpq extensions` | 0 | **89 个插件**（已启用 89）· 分类 verification 31 / quality 35 / documentation 8 / workflow 14 / integration 1 |
| `extensions-list.json` | `bpq extensions --json` | 0 | 同上的机读版本（含 `pluginsDir` / `manifest` 字段 / `enabled` / `path`） |
| `extensions-run-product.txt` | `bpq extensions run --dir 送审/04-验收材料/unzipped-product` | 1 | 89 插件全部成功执行 · **30 条发现（阻断 0 / 严重 8 / 轻微 22）· 判定 WARN** |
| `extensions-run-product.json` | 同上 + `--json` | 1 | 完整 `{ dir, ranAt, results, summary }` |
| `extensions-run-orchestrator.txt` | `bpq extensions run --dir workflow-orchestrator` | 1 | 89 插件全部成功执行 · **32 条发现（阻断 0 / 严重 3 / 轻微 29）· 判定 WARN** |
| `presets.txt` | `bpq presets` | 0 | 36 个预设 / 89 个候选模型 / 本地 3；协议 openai-compatible 33 · anthropic-messages 1 · gemini 1 · ollama 1 |
| `presets-deepseek.txt` | `bpq presets deepseek` | 0 | 单个预设详情（Base URL / 环境变量 / 候选模型 / 说明） |
| `skills.txt` | `bpq skills` | 0 | 技能库 **204 条**（内置 4 + `skills/` 技能卡 200，5 分类各 40） |

## 审计发现摘要（真实结果，未做删改）

- **产品目录（unzipped-product · 113 文件）**：8 条严重 = `secret-fallback` ×3（支付密钥默认值兜底）+ `no-innerhtml` ×3（上传预览 `innerHTML`）+ `no-empty-catch` ×2；22 条轻微 = `js-var-declaration` ×10、`console-guard` ×2、`cookie-flags` ×2、`changelog/license/file-header/readme-usage/gitignore/lockfile/package-meta/editorconfig` 各 1。
- **编排器目录（workflow-orchestrator）**：3 条严重 = `no-eval`（`new Function` 动态 import）· `weak-hash`（`createHash('sha1')`）· `package-scripts`（根 `package.json` 缺 `test` 脚本）；29 条轻微含 `file-header` ×10、`console-guard`、`cors-wildcard`、`changelog`、`license`、`gitignore`、`package-meta` 等。
- 说明：两处误报已在前两轮修复（`shell-injection-guard` 不再误判 `db.exec` SQL 调用；`workflow-permissions` 改用 ESM 导入避免静默空结果）。

## 复跑

```powershell
cd D:\test\orchestrator-handoff-20261227\orchestrator
node workflow-orchestrator\dist\cli\bpq.cjs extensions
node workflow-orchestrator\dist\cli\bpq.cjs extensions run --dir 送审\04-验收材料\unzipped-product
node workflow-orchestrator\dist\cli\bpq.cjs presets
node workflow-orchestrator\dist\cli\bpq.cjs skills
```

对应回归门禁：`verify/extension-registry.verify.ts`（89 插件 / 缺陷夹具 89/89 命中 94 条 · 干净夹具 0 发现 / SQLite / HTTP 端到端）、`verify/plugins-contract.verify.ts`（89 文件 / 178 契约用例）、`verify/skill-library.verify.ts`（200 卡 / 204 条）、`verify/api-presets.verify.ts`（36 预设 / 89 模型）、`verify/scaffolds.verify.ts`（15 模板独立运行）、`verify/case-library.verify.ts`（29 案例解析一致）、`verify/bpq-cli.verify.ts`（14 组）。

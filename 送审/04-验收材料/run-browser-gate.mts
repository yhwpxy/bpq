// 独立浏览器门禁回放（送审自带脚本）：
// 用法（在 orchestrator/ 仓库根目录）：
//   $env:ORCH_OFFLINE_VERIFY="1"
//   node workflow-orchestrator\node_modules\tsx\dist\cli.mjs 送审\04-验收材料\run-browser-gate.mts 送审\04-验收材料\unzipped-product
// 或在 orchestrator/workflow-orchestrator 目录：
//   node node_modules\tsx\dist\cli.mjs ..\送审\04-验收材料\run-browser-gate.mts ..\送审\04-验收材料\unzipped-product
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runBrowserGate} from '../../workflow-orchestrator/src/engines/browser-gate.ts';

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const target = resolve(process.argv[2] ?? resolve(here, 'unzipped-product'));
  const res = await runBrowserGate(target, {requirePersistentSqlite: true});
  if (!res) {
    console.log('未找到 src/web/server.mjs：', target);
    process.exitCode = 2;
    return;
  }
  console.log('PASSED:', res.passed);
  console.log('SUMMARY:', res.summary);
  console.log('--- OUTPUT ---');
  console.log(res.output);
  if (!res.passed) {
    console.log('--- FINDINGS ---');
    for (const f of res.findings) console.log(f);
    process.exitCode = 1;
  }
}

main().catch(e => {
  console.error(e);
  process.exitCode = 1;
});

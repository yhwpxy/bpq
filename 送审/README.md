# 送审材料 · A4 组 · 编排器（需求工程 → 软件设计 → 工作流编排）

> 预答辩材料总入口。建议阅读顺序：**答辩 PPT → 演示脚本 → 验收报告 → 工程笔记**。

## 1. 目录

```text
送审/
├── README.md                                 # 本文件：材料索引与复现说明
├── 01-答辩PPT/
│   ├── BPQ-预答辩.pptx                        # 19 页 · 12 分钟（PPT + 演示）
│   ├── BPQ-预答辩.pdf                         # 同内容 PDF 预览
│   ├── BPQ-预答辩-演示视频.mp4                 # 19 页幻灯片自动播放视频（5s/页 · 1080p 24fps · 无旁白，PowerPoint 导出，15.1 MB）
│   └── build_deck.py                          # 生成脚本（python-pptx，可复现）
├── 02-演示脚本/
│   └── 演示脚本-12分钟.md                      # 时间分配 · 现场演示步骤 · 兜底方案 · Q&A 备忘
├── 03-工程笔记/
│   └── 工程笔记.md                            # 设计取舍 · 实跑数据 · 踩坑与修复 · 反思
├── 04-验收材料/
│   ├── ACCEPTANCE-REPORT.md                   # 验收报告（AC 通过情况 · 门禁输出 · 实际花费 · 边界）
│   ├── complex-case-1-campus-marketplace-wf002-run-c8fb557e-final.zip          # v1 编排器快照（112 文件）
│   ├── complex-case-1-campus-marketplace-wf002-run-c8fb557e-v2-extended.zip    # v2 三端加厚演示版（113 文件）
│   ├── SHA256.txt                             # 两个 ZIP 的 SHA-256
│   ├── browser-gate-output.txt                # 独立浏览器门禁输出（v2，PASS）
│   ├── start-smoke.txt                        # 启动冒烟（/healthz /readyz /products 搜索）
│   ├── gate-output-final.txt                  # P3.GATE 第 6 次（通过）尝试的摘要与证据
│   ├── final-check.log                        # node scripts/check.mjs 最终检查日志（exit 0）
│   ├── product-manifest.json / product-tree.json / run-detail.json
│   ├── run-browser-gate.mts                   # 门禁回放脚本（见 §4）
│   ├── native-cli-thread/                     # 原生 CLI Agent 线程实跑证据：单节点 / 2 波 3 节点 / 整案 full-* / R2 重跑 r2-* + 首轮快照 ZIP
│   ├── benchmark/                             # 编排器 V-Bench v2 多产物：总报告 + 两产物报告 + 消融 + 数据集 + Product B + 原始 JSON
│   ├── bpq-cli/                               # bpq 编排器 CLI 真实输出样例（status/engines/gate/report 等）+ README
│   ├── delivery-reverify/                     # 交付包干净目录复验：report.md / result.json / 日志
│   ├── release/                               # 便携 Web 发布包 zip + SHA256 + 冒烟说明 + 桌面发布包元数据/冒烟（desktop.md）
│   ├── extensions/                            # 扩展中心真实 CLI 输出：89 插件列表、产品/编排器审计、36 API 预设、204 技能 + README
│   ├── screenshots/                           # 19 张真实截图（1440 / 390 双视口 + 商品示意图 + 相似商品推荐）
│   └── unzipped-product/                      # v2 产物解压副本（可直接 npm start / npm test）
└── 贡献分配表.csv                              # 成员 / 角色 / 贡献内容 / 贡献百分比
```

## 2. 关键数字

| 项 | 值 |
| --- | --- |
| 实跑 | `run-c8fb557e` · WF-002 v1.0 · `succeeded` · 2026-12-27 08:48Z→16:26Z |
| 节点 / 返工 | 40/41 节点成功（1 跳过）· 3 轮有界返工 · 6 条缺陷（5 verified） |
| 验收 | 产物清单 **15/15 AC passed**；ZIP 重解压逐条 AC **70 用例**全过 |
| 独立浏览器门禁 | **PASS**：五页面 · 登录 · keyword 搜索 · 加购 · 下单 · SQLite（12 表 5→10 行）· 换端口重启会话/订单仍在 |
| 实际花费 | **$18.220841**（预算 $20；输入 23.51M / 缓存 20.17M / 输出 1.13M tokens） |
| v2 产物 | 16 个测试文件 / **73 用例全过**（v1 15 文件 70 用例 + `marketplace-v2.test.mjs` 3 项） |
| ZIP SHA-256（v1 快照） | `29b28fab5d1a9a5bb05bf71085670220bf390655948314a6e0a826c575472d5c` |
| ZIP SHA-256（v2 加厚） | `ef55767b985f98dce85f6da4b429f0a1031ef85a701202f96cdf325959797820` |
| 原生 CLI Agent 线程 | 单节点 `run-25ae996f`（31.5s · gatePassed · 门禁 11/11）与**多波次并行 `run-fb82f399`**（2 波 3 节点 + 门禁，A/B 并行、1m48s、worktree 81 测试全过）均 succeeded；整案 R1 `run-1a9e8c24`（WF-007）24/24 task succeeded 但 4 类契约缺口 4 轮返工未收敛（人工取消）→ **契约对齐后 R2 `run-e445001c`（WF-009）第 1 轮 succeeded：0 返工 · 97 分钟 · 172 文件 / 1,196,870 字节 · 15/15 AC · 独立浏览器门禁 PASS · 独立复验 43/43 测试 · `spentUsd=0`**；证据 `04-验收材料/native-cli-thread/r2-*` 与验收报告 §17 |
| **V-Bench v2.1 三评估轴验证基准** | **3 套件 × 67 个突变体（57 个种子缺陷 + 10 个对照）→ 57/57 检出 · 漏检 0 · 误报 0**：Product A `campus-v2`（native-api v2，113 文件 / 73 测试）31/31（测试 28 · 门禁 7 · 仅门禁 3）· 123s；Product C `cli-r2`（原生 CLI 线程 R2 独立实现，172 文件 / 43 测试）17/17（测试 17 · 门禁 4）· 89s；**第三评估轴 `preflight`**（`mini-shop` 静态夹具 6 文件，`inspectProjectStructure` 静态预检）9/9 结构缺陷 + 4/4 对照 · <1s；两产物三配置消融（A 28/31→7/31→31/31；C 17/17→4/17→17/17）；公开数据集 `benchmark/dataset/vbench-v2.json`（67 突变体）；Product B 真实产物评估保留；报告 `04-验收材料/benchmark/` 与验收报告 §22–§23 |
| **`bpq` 编排器 CLI** | **13 个命令**（`status / engines / templates / workflows / workflow / runs / run / gate / report / bench / extensions / presets / skills`；`bench` 读取 V-Bench v2.1 三评估轴结果，本地文件、无需工作台，全检出退出 0 否则 1；`extensions run [id...] [--dir DIR]` 对目录执行审计，判定 PASS/WARN/BLOCKED，非 PASS 退出 1），`engines` 探测 12 个本机编码 CLI（本机识别 opencode v2.6.7）并展示编排器引擎；`--json` 机读，`gate` 通过退出 0 / 未通过退出 1；离线回归 `verify/bpq-cli.verify.ts` **14 组**用例；样例 `04-验收材料/bpq-cli/` 与 `04-验收材料/extensions/` |
| **扩展中心（插件 / 技能 / API 预设 / 脚手架 / 案例库）** | `plugins/` **89 个审计插件**（5 分类：验证 31 / 质量 35 / 文档 8 / 流程 14 / 集成 1；**97 条规则**；每个插件含契约自测）；`skills/` **200 张技能卡** + 内置 4 = **204 条技能**；**36 个多供应商 API 预设**（4 协议 / 89 个候选模型 / 本地 3）；`scaffolds/` **15 个可运行脚手架模板**；`cases/` **29 个复杂案例规格**（24 个领域）；`products/` R1/R2 两个 CLI 线程产物源码（175 / 172 文件）；HTTP `/api/extensions`、`/api/extensions/:id/toggle`、`/api/extensions/run`、`/api/api-presets`；工作台「扩展中心」视图；回归 6 个门禁（extension-registry 缺陷夹具 89/89 命中 94 条 · 干净夹具 0 发现；skill-library 200 卡 / 204 条；api-presets 36/89；scaffolds 15 模板独立运行通过；case-library 29 案例解析一致；plugins-contract 89 文件 / 178 用例）；验收报告 §27–§28 |
| **多 CLI 原生线程** | `scripts/cli-agent-core.mjs` + `claude/codex/gemini-cli-agent.mjs`（与 `opencode-cli-agent.mjs` 同一契约，假 CLI 夹具回归 `verify/multi-cli-agent.verify.ts`）；`ORCH_AGENT_CMD=node scripts/<provider>-cli-agent.mjs` |
| **交付包干净目录复验** | 临时目录解压 v2 ZIP → SHA-256 一致 → 干净目录测试 **73/73** → 空库启动真实服务冒烟通过 → 独立浏览器门禁 **PASS**（10.1s）；报告 `04-验收材料/delivery-reverify/report.md` |
| **发布包 / 线上站点** | **便携 Web**：`WorkflowOrchestrator-v0.2.0-portable-web.zip`（16 文件 / 1,608,478 字节，解压冒烟 `Smoke /api/health HTTP 200`）；**Windows 桌面**：`WorkflowOrchestrator-v0.2.0-win32-x64-desktop.zip`（Electron 44 · 160,124,630 字节 · 解压 80 文件，`ORCH_SMOKE_EXIT=1` 冒烟 2.8s 退出并生成 `orchestrator.sqlite` 458,752 字节；zip 位于 `workflow-orchestrator/release/`，元数据与冒烟见 `04-验收材料/release/desktop.md`）；**文档站** 6 页 `site/docs/`（含扩展中心 `extensions.html`）· **GitHub Pages 上线**：https://stu210917.github.io/bpq/ （落地页 + `/docs/benchmark.html` + `/docs/extensions.html` HTTP 200） |
| **质量门禁** | `node scripts/check.mjs` exit 0：137 参考文件 / **75 localFixes** / **56 localAdditions** / **32 verify 门禁** / 38 项测试 |

## 3. 一分钟跑起来（产物）

```powershell
Expand-Archive "送审\04-验收材料\complex-case-1-campus-marketplace-wf002-run-c8fb557e-v2-extended.zip" -DestinationPath "$env:TEMP\campus-demo" -Force
cd "$env:TEMP\campus-demo"
npm start        # http://127.0.0.1:3000  （可设 PORT / HOST / DB_PATH）
npm test         # 16 个测试文件 / 73 个用例
```

演示账号：任意学号 + 姓名登录（学号填 `admin` 为运营管理员）；种子卖家 `SEED-SELLER`（校园小站）。体验路径见 `02-演示脚本`。

## 4. 复现校验（编排器仓库根目录）

```powershell
node scripts\check.mjs                                             # 参考一致性 + 类型 + 构建（含 bpq CLI）+ 26 个 verify 门禁 + 38 项测试
$env:ORCH_OFFLINE_VERIFY="1"
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs 送审\04-验收材料\run-browser-gate.mts 送审\04-验收材料\unzipped-product
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs scripts\delivery-reverify.mts          # 交付包干净目录复验（解压→哈希→测试→冒烟→门禁）
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs benchmark\vbench-multi.mts --jobs 3       # V-Bench v2 多产物基准（2 产物 × 54 突变体，约 3.5 分钟）
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs benchmark\validate-mutants.mts           # 校验 54 个突变体 edit 精确命中
node workflow-orchestrator\node_modules\tsx\dist\cli.mjs benchmark\vbench-multi.mts --jobs 3 --ablation   # 两产物 × 三配置消融
node workflow-orchestrator\dist\cli\bpq.cjs engines                                            # 本机编码 CLI 探测 + 编排器引擎（需工作台已启动）
node workflow-orchestrator\dist\cli\bpq.cjs bench                                              # V-Bench v2.1 三评估轴结果（本地文件，无需工作台）
node workflow-orchestrator\dist\cli\bpq.cjs gate run-c8fb557e                                  # 编排器 CLI 查看门禁（需工作台已启动）
```

第二条命令对 `unzipped-product/` 跑一次独立 Edge 浏览器门禁，期望 `PASSED: true` 与 `restart-session PASS; restart-order PASS`。

## 5. 说明

- **v1 与 v2 的关系**：v1（`…-final.zip`，112 文件 / 15 AC / 70 用例）是编排器 `run-c8fb557e` 的原始产物快照；v2（`…-v2-extended.zip`，113 文件 / 73 用例）是在 v1 上**人工加厚**的演示版（卖家中心、运营后台、沙箱支付、评价/投诉/消息、订单流转），v1 的 15 条 AC 与独立浏览器门禁保持全绿。
- **仍为模拟 / 边界**：校园 SSO 为学号+姓名本地绑定；支付为沙箱网关（HMAC 签名与持久化幂等为真实实现）；默认执行线程为受限 native-api 工具回路，本轮新增原生 CLI Agent 线程（OpenCode CLI → `agent-coder` 执行桥），单节点 `run-25ae996f`、2 波 3 节点并行 `run-fb82f399` succeeded，整案 CLI 线程 R1（run-1a9e8c24）门禁 4 轮未收敛后，契约对齐并重跑 R2 `run-e445001c`（WF-009）第 1 轮 succeeded（0 返工 · 97 分钟 · 15/15 AC · 独立浏览器门禁 PASS）；45 节点整案默认模板未改默认引擎（仍为 native-api）；Router 为静态壳；本次运行未开启人工门禁 / QA / 安全评审。
- **结算与复验边界**：V-Bench v2 是 2 个独立产物（同一需求领域的两份实现）× 48 个人工挑选种子缺陷 + 6 对照 + 公开数据集 JSON，不是跨领域公开题库；`bpq` CLI 为 9 个只读 API 命令 + 本地 `bench` 命令；桌面 zip 只做了启动/加载/自动退出冒烟，未做 GUI 交互人工验收；仍待补：跨领域题库、多 CLI 真实模型实跑、插件市场/远程协同/手机端。
- **参考基线**：三子系统移植自 `ycwang-April/SE-TeamPrjoect@472cd7a`，本地修复 74 个文件、新增 44 个文件（`docs/reference-manifest.json` 逐文件 sha256 与原因登记）。
- **第二轮补齐（2026-12-28）**：V-Bench 消融（三配置）+ Product B 真实产物评估；多 CLI 原生线程包装器（claude / codex / gemini）与 `bpq engines`；门禁契约对齐（宿主门禁契约进 agent-coder 提示词 + helper/黑盒测试启发式）并重跑整案 CLI 线程 R2 `run-e445001c` 第 1 轮 succeeded（0 返工 · 97 分钟 · 15/15 AC · 门禁 PASS，§17）；默认模型统一为 `deepseek-v4.1-flash`（§21）；双生执行图连线优化；项目结构静态预检；便携 Web 发布包（1.07 MB，冒烟 PASS）；落地页 `site/`、CI、CHANGELOG、docs 索引。
- **第四轮扩容（2026-12-28）**：V-Bench v2 多产物基准（2 产物 × 48 缺陷 + 6 对照，48/48 检出、误报 0）+ 公开数据集 + 两产物消融（§22）；Windows 桌面发布包（Electron 44 · 160.1 MB，冒烟 2.8s 退出）；文档站 `site/docs/` 5 页；`site/index.html` V-Bench v2 结果卡；验收报告 §22。
- **第五轮（2026-12-28）**：V-Bench v2.1 第三评估轴 `preflight`（静态结构预检 9/9 缺陷 + 4/4 对照 · 总 3 套件 × 67 突变体 / 57 缺陷 57/57 检出 / 误报 0，§23.2）；`bpq bench` 第 10 命令（§23.3）；文档站与落地页 UI 升级（§23.1）；GitHub Pages 上线 https://stu210917.github.io/bpq/ （§23.4）。
- **贡献分配表**：成员一列当前使用 GitHub 账号代称（`yhwpxy` / `stu210917`），百分比按 50/50 均分；提交前请按实际成员姓名与分工比例修改 `贡献分配表.csv`。

# bpq CLI 输出样例（送审证据）

> 来源：`workflow-orchestrator/dist/cli/bpq.cjs`（`src/cli/bpq.ts` 构建产物）对运行中的编排器 `http://127.0.0.1:4190` 的真实只读调用（2026-12-28T03:40Z 重新采集，整案 CLI 线程 R2 `run-e445001c` 已 succeeded；服务重启后已加载新代码与默认模型）。

| 文件 | 命令 | 说明 |
| --- | --- | --- |
| `status.txt` | `bpq status` | 工作台健康、执行引擎（opencode-cli-agent 1.0.0 · deepseek-v4.1-flash · 并发 3 · 超时 900s）、基础设施（默认模型 deepseek-v4.1-flash）、资源计数、运行中与最近运行 |
| `engines.txt` | `bpq engines` | 12 个候选 CLI 探测结果（本机识别 opencode v2.6.7；claude / codex / gemini 未安装） |
| `templates.txt` | `bpq templates` | 6 个内置预设（3 通用 + 3 复杂）及 FR/NFR · AC · 模块统计 |
| `workflows.txt` | `bpq workflows` | 9 个工作流（WF-001..WF-009）及当前版本 |
| `workflow-WF-006.txt` | `bpq workflow WF-006` | 2 波 3 节点 CLI 线程工作流详情：规模、校验/试运行、AC 列表（含命令）、任务节点表 |
| `runs.txt` | `bpq runs --limit 6` | 最近 6 次运行（按开始时间倒序；首行 `run-e445001c succeeded`） |
| `run-run-fb82f399.txt` | `bpq run run-fb82f399` | 运行详情：节点状态表、执行尝试统计、人工门禁 |
| `gate-run-fb82f399.txt` | `bpq gate run-fb82f399` | 门禁结果：CLI.GATE 摘要、独立浏览器门禁通过、产物快照 116 文件 / 584,122 字节、AC 3/3、门禁判定通过（退出码 0） |
| `report-run-fb82f399.md` | `bpq report run-fb82f399` | 生成的 Markdown 验收报告（概览 / 门禁 / AC 表 / 节点 / 尝试明细 / 人工门禁） |
| `gate-run-e445001c.txt` | `bpq gate run-e445001c` | 整案 R2 门禁结果：`P3.GATE` 第 1 次尝试即通过（AC 15 条 + 独立浏览器验收通过；退出码 0） |
| `report-run-e445001c.md` | `bpq report run-e445001c` | 整案 R2 的 Markdown 验收报告（15/15 AC、23 task succeeded + 1 skipped、返工 0、`spentUsd=0`） |

回归：`workflow-orchestrator/verify/bpq-cli.verify.ts`（离线回环桩，10 组用例）；说明：`docs/bpq-cli.md`。

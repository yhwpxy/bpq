# 交付包干净目录复验报告 · complex-case-1-campus-marketplace-wf002-run-c8fb557e-v2-extended.zip

- 生成时间：2026-12-28T08:28:58.298Z（`scripts/delivery-reverify.mts`）
- 运行环境：Node v24.21.0 · win32 x64
- 复验结论：**通过（PASS）**

> 复验在系统临时目录中完成：解压交付 ZIP → 校验哈希 → 干净目录全量测试 → 真实服务冒烟 → 独立浏览器门禁。不复用工作树、不读取产物之外的任何状态。

## 1 · 交付包

| 项 | 值 |
| --- | --- |
| ZIP | `complex-case-1-campus-marketplace-wf002-run-c8fb557e-v2-extended.zip` |
| SHA-256（复算） | `ef55767b985f98dce85f6da4b429f0a1031ef85a701202f96cdf325959797820` |
| SHA-256（SHA256.txt） | `ef55767b985f98dce85f6da4b429f0a1031ef85a701202f96cdf325959797820` |
| 哈希一致 | 是 |
| 文件数 / 字节数 | 113 / 582069 |
| 测试文件数 | 16 |
| package.json / README.md / src/web/server.mjs | 有 / 有 / 有 |

## 2 · 干净目录全量测试（`node --test`）

| 退出码 | tests | pass | fail | 耗时 | 结果 |
| --- | --- | --- | --- | --- | --- |
| 0 | 73 | 73 | 0 | 1.5s | 通过 |

完整输出见 `tests.log`。

## 3 · 真实服务冒烟（空库启动）

- GET /healthz → {"status":"ok"}
- GET /readyz → {"status":"ready"}
- GET /products 含种子商品「二手 iPhone 13」→ true
- GET /products/1 → HTTP 200，含商品标题 → true

## 4 · 独立浏览器门禁

- 结果：**PASS** · 独立浏览器检查通过：页面渲染、登录、加购与下单流程均通过 · 耗时 13.5s
- 完整输出见 `browser-gate.log`（真实 Edge/Chromium：页面渲染 → 登录 → 关键词搜索 → 加购 → 下单 → SQLite 行数增长 → 换端口重启 → 会话/订单仍在）。

## 复跑方式

```powershell
# 在 orchestrator 仓库根目录
node workflow-orchestrator/node_modules/tsx/dist/cli.mjs scripts/delivery-reverify.mts
```

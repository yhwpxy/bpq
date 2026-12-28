# 第 6 波区块契约（P2.W6.LEAD · 统一入口）

> 本文件是第 6 波区块（Wave 6 Block）的**唯一对外契约**。
> 区块内部结构（任务切片 P2.T15）对其他区块与下游不可见，下游仅需按本契约衔接。

## 1. 区块定位

第 6 波区块是「校园二手交易平台」实现编排中的**运营治理与收尾区块**，承接第 5 波区块交付（P2.W5.JOIN）并完成下列需求的落地与整体收敛：

| 类别 | 需求编号 |
|---|---|
| 运营治理 | FR-11（商品审核、违规下架、操作留痕） |
| 角色鉴权 | FR-13（越权 403 + 审计） |
| 审计合规 | FR-14（追加式审计日志，按订单号检索） |
| 报表看板 | FR-12（成交量/活跃/GMV/投诉处理时长日维度看板与报表导出） |
| 支付与退款 | FR-06（回调签名 + 持久化幂等去重） |
| 退款补偿 | FR-07（退款金额计算 + 失败补偿队列 + 告警） |
| 评价信用 | FR-09（双向互评、信用分、订单内唯一） |
| 用户与发布 | FR-01（学号绑定 + 会话令牌） |
| 商品发布 | FR-02（发布 + 九图压缩） |
| 搜索筛选 | FR-03（SQLite 索引组合筛选 + 排序） |
| 下单库存 | FR-04（SQLite 事务原子预占库存） |
| 订单状态机 | FR-05（六态流转 + 非法迁移错误码） |
| 浏览器页面 | FR-15（五个页面 + 可提交搜索表单 + 登录表单） |
| 启动与恢复 | FR-16（启动脚本 + 健康检查 + 重启恢复） |
| 非功能 | NFR-01（万级 p95<300ms）、NFR-02（整数分）、NFR-03（写事务）、NFR-05（并发不超卖）、NFR-07（SQLite 持久化） |

> 说明：第 6 波作为收尾区块，对上游已交付能力（支付退款、评价投诉、前端页面）进行**集成与合规收敛**，并新增运营治理与审计看板能力；不重复实现上游已完成模块，仅补齐缺口并打通全链路。

## 2. 输入契约

来自第 5 波区块交付（P2.W5.JOIN），经统一入口接收：

| 上游来源 | 已交付能力 | 本区块依赖方式 |
|---|---|---|
| P2.W5.JOIN | 第 5 波汇聚同步完成 | 作为上游汇聚屏障 |
| P2.T6 | 支付与退款回调模块（`src/payment/**`） | 复用 FR-06/FR-07 能力，注入本区块审计与看板 |
| P2.T8 | 评价与投诉工单模块（`src/review/**`） | 复用 FR-09/FR-10 能力 |
| P2.T12 | 前端页面与移动端适配（`src/web/server.mjs`） | 复用 FR-15 页面路由 |
| P2.W4.LEAD / P2.W5.LEAD | 第 4/5 波契约文档 | 作为术语与边界对齐依据 |

本区块不修改上游 fileScope 内的文件；若需扩展，仅通过区块内部 `src/**` 新增文件或协调路由接入。

## 3. 本区块内部结构（对下游透明）

- 任务切片：**P2.T15**（唯一切片，负责运营治理 + 审计 + 看板 + 全链路收敛自检）。
- 内部可自由拆分与调整；下游无需感知 P2.T15 的切分细节。

## 4. 输出契约（对外接口）

### 4.1 持久化（SQLite，`node:sqlite`）

本区块必须确保以下数据表真实存在并通过幂等迁移建立（可复用上游建表，不得用进程内 Map/JSON/localStorage 冒充）：

| 表 | 职责 | 关键约束 |
|---|---|---|
| accounts | 账号/学号/姓名/角色/信用分 | 学号唯一（禁止重复绑定） |
| sessions | 可刷新会话令牌 | 持久化，可撤销 |
| products | 商品（标题/描述/成色/价格/校区/院系/分类/图片） | 价格整数分 |
| inventory | 商品库存 | 库存预占原子性 |
| cart_items | 购物车 | 关联买家与商品 |
| orders | 订单（六态状态机） | 状态字段受约束 |
| payment_idempotency | 支付回调幂等记录 | 回调令牌唯一 |
| reviews | 双向评价 | 订单内每人唯一 |
| complaints | 投诉工单 | 超时升级 |
| audit_logs | 追加式审计日志 | 只追加，按订单号检索 |
| admin_actions | 运营操作（审核/下架）记录 | 记录操作人 + 原因 |

### 4.2 运营治理接口（本区块新增）

| 接口 | 方法 | 说明 |
|---|---|---|
| `/admin/products/pending` | GET | 运营管理员查看待审核商品 |
| `/admin/products/:id/approve` | POST | 审核通过 |
| `/admin/products/:id/takedown` | POST | 违规下架，记录原因 + 操作人 |
| `/admin/dashboard` | GET | 日维度看板（成交量/活跃/GMV/投诉处理时长） |
| `/admin/dashboard/export` | GET | 报表导出 |
| `/admin/audit` | GET | 按订单号检索审计日志 |

### 4.3 鉴权与审计

- 所有接口按角色鉴权；学生访问运营接口返回 **403** 并写入审计日志。
- 审计日志只允许追加（append-only），记录操作人、对象、前后状态、时间。

### 4.4 错误码约定

| 错误码 | 含义 |
|---|---|
| 403 | 越权访问（学生访问运营接口） |
| 409 | 库存不足 / 学号重复绑定 / 重复评价 / 重复回调 |
| 422 | 非法订单状态迁移 / 非法参数 |
| 400 | 签名校验失败 / 请求体非法 |
| 404 | 资源不存在 |
| 503 | 服务不可用 / 健康检查失败 |

## 5. 验收归属

本区块对外承担下列验收标准的通过责任（下游以此作为通过依据）：

| 验收 | 命令 | 本区块责任 |
|---|---|---|
| AC-01 | `node --test test/auth.test.mjs` | FR-01 |
| AC-02 | `node --test test/catalog.test.mjs` | FR-02 |
| AC-03 | `node --test test/search.test.mjs` | FR-03 |
| AC-04 | `node --test test/cart-order.test.mjs` | FR-04 |
| AC-05 | `node --test test/order-state.test.mjs` | FR-05 |
| AC-06 | `node --test test/payment-idempotent.test.mjs` | FR-06 |
| AC-07 | `node --test test/review-complaint.test.mjs` | FR-09 / FR-10 |
| AC-08 | `node --test test/admin-audit.test.mjs` | FR-11 / FR-12 |
| AC-09 | `node --test test/permission-403.test.mjs` | FR-13 |
| AC-10 | `node --test test/money-integer.test.mjs` | NFR-02 |
| AC-11 | `node --test test/ui-smoke.test.mjs` | FR-15 |
| AC-12 | `node --test test/health-restart.test.mjs` | FR-16 |
| AC-13 | `node --test test/persistence.test.mjs` | NFR-07 / FR-01 / FR-06 / FR-16 |
| AC-14 | `node --test test/concurrency.test.mjs` | NFR-03 / NFR-05 / FR-04 |
| AC-15 | `node --test test/search-performance.test.mjs` | NFR-01 |

> 本区块**不写入测试文件**（`test/**` 由自动化验收切片负责），但必须保证实现使上述测试可运行并通过。

## 6. 交付物约束

- 本区块对外提交仅本契约文件 `docs/blocks/w6-contract.md`。
- 区块内部真实实现文件位于 `src/**`（由 P2.T15 产出），不含 `*.deliverable.md` 占位说明。
- 运行入口：`npm start` 启动 `src/web/server.mjs`，尊重 `PORT`/`HOST`，保留 `/healthz`、`/readyz`。
- 一键测试：`npm test`（`node --test`），`package.json` 的 `engines.node` 声明 `>= 24`。

## 7. 领域术语（统一命名契约）

严格沿用全局术语表：**EnrollmentTicket**（选课凭证，此处指学号绑定的一次幂等尝试）、**JournalEntry**（整数分复式记账，此处对应订单金额与退款金额）、**ReworkLoop**（有界返工回滚环）、**TwinGraph**（孪生图）。

在规格、注释、任务节点中，禁止使用禁用别名（如 float balance、loose booking、untracked seat、ad-hoc flowchart 等）。

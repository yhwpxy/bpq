# 第 4 波区块契约（P2.W4 — 区块主 DEV 统一入口）

> 本文件是第 4 波区块的**唯一对外契约**。下游区块、验收切片与编排层只依赖本契约，
> 无需了解本区块内部任务切片的组织方式（TwinGraph 内部节点为 `P2.T8`、`P2.T12`）。

## 1. 区块定位

- 区块编号：P2.W4
- 角色：区块主 DEV（LEAD），承接第 3 波汇聚屏障交付（P2.W3.JOIN），并向编排层提交**一份**区块契约。
- 覆盖需求：`FR-09`（双向评价与信用分）、`FR-10`（投诉工单与超时升级）、`FR-15`（五个浏览器可操作页面与登录/搜索交互）。
- 职责边界：本区块不重复实现上游已交付的账号/会话、商品、搜索、购物车/下单、订单状态机、站内消息等能力，只在其**共享 SQLite schema 与模块契约**之上补齐「评价 + 投诉 + Web UI」能力，并将 Web UI 与全部上游模块组装为可运行服务。

## 2. 输入契约（来自 P2.W3.JOIN）

本区块可复用且必须保持兼容的上游模块（均基于 `node:sqlite`，共享 `DB_PATH` 指定的数据库文件）：

| 上游切片 | fileScope | 对外能力（本区块依赖） |
|---|---|---|
| P2.T1 账号/会话/审计 | `src/auth/**` | 学号绑定、可刷新会话令牌、角色鉴权、审计追加 |
| P2.T2 商品发布/媒体 | `src/catalog/**` | 商品落库、成色/价格整数分校验、图片压缩与数量上限 |
| P2.T3 搜索筛选引擎 | `src/search/**` | `searchProducts` 组合筛选 + 排序 + 分页，SQLite 索引 |
| P2.T4 购物车/下单 | `src/cart/**` | 购物车、SQLite 写事务原子预占库存、批量下单 |
| P2.T5 订单状态机 | `src/order/**` | 六态迁移、非法迁移错误码、取消回退库存、审计前后状态 |
| P2.T7 站内消息/通知 | `src/notice/**` | 按订单隔离的会商消息 |

**约定**：所有模块共享同一 `DB_PATH`，金额统一整数分（IntegerMinorUnit），订单状态集合为
`{ PENDING_PAYMENT, PAID, PENDING_DELIVERY, COMPLETED, AFTER_SALE, CANCELLED }`。
任何上游命名冲突或术语漂移一律以《工程宪法》领域术语表为准：`EnrollmentTicket`、
`JournalEntry`、`ReworkLoop`、`TwinGraph`。

## 3. 区块内部切片（对外不透明）

### 3.1 P2.T8 — 评价与投诉模块（fileScope：`src/review/**`，覆盖 FR-09 / FR-10）

交付内容：

- `src/review/p2-t8-impl.mjs`：`ReviewService` / `ComplaintService`（db-first，无进程内 Map 作为唯一数据源）。
- 评价能力：
  - 交易完成后（订单状态 `COMPLETED`）买卖双方互评，各提交 `rating`（1~5）与 `comment`；
  - 同一订单同一评价人仅能评价一次，由 `UNIQUE(order_id, reviewer_id)` 约束兜底，重复评价返回 `DUPLICATE_REVIEW`；
  - 评价落库后重算并持久化被评人信用分（`credit_score`），必须在同一 SQLite 写事务内完成，保证评价记录与信用分一致。
- 投诉能力：
  - 买家可对商品或卖家发起投诉工单（`complaint`），记录对象类型/对象 id、原因、状态与创建时间；
  - 工单状态 `{ OPEN, ESCALATED, RESOLVED, CLOSED }`，记录 `deadline_at`；
  - 超过处理时限（`deadline_at` 已过且仍为 `OPEN`）自动升级为 `ESCALATED` 并归口运营管理员队列，升级必须由 SQLite 查询驱动（基于时间条件），不得依赖进程内定时器作为唯一升级途径。

### 3.2 P2.T12 — Web UI 服务组装（fileScope：`src/web/**`，覆盖 FR-15）

交付内容：

- `src/web/server.mjs`：`npm start` 入口，尊重 `PORT` / `HOST` / `DB_PATH` 环境变量；
- 路由契约（见第 4 节）：
  - `GET /`（重定向或指向商品列表）
  - `GET /products`（**可见且可提交**的搜索表单，关键词字段名 `keyword`，提交后真实过滤 SQLite）
  - `GET /products/:id`（商品详情）
  - `GET /cart`（购物车，未登录引导登录）
  - `GET /orders`（订单，未登录引导登录）
  - `GET /profile`（个人中心，**浏览器可提交登录表单**，字段名 `studentId`、`name`，含登录按钮，登录后建立会话）
  - `GET /healthz`、`GET /readyz`
- 未登录加购 / 下单时，服务端返回引导至登录入口（`/profile`），不得直接放行匿名写操作。
- 页面具备可点击链接 / 按钮 / 表单，移动端可正常操作。

## 4. 对外 HTTP 接口（区块级契约）

| 方法 | 路径 | 鉴权 | 说明 | 关键错误码 |
|---|---|---|---|---|
| GET | `/` | 公开 | 首页（重定向 `/products`） | — |
| GET | `/products` | 公开 | 商品列表 + `keyword` 搜索表单（真实 SQLite 过滤） | — |
| GET | `/products/:id` | 公开 | 商品详情 | `NOT_FOUND` |
| POST | `/api/reviews` | 学生 | 提交评价（幂等：同订单同人一次） | `DUPLICATE_REVIEW`、`ORDER_NOT_COMPLETED`、`FORBIDDEN` |
| GET | `/api/reviews/:orderId` | 学生 | 查询订单评价 | `NOT_FOUND` |
| POST | `/api/complaints` | 学生 | 发起投诉工单 | `INVALID_TARGET`、`FORBIDDEN` |
| GET | `/api/admin/complaints` | 运营 | 查询/升级投诉队列 | `FORBIDDEN` |
| GET | `/healthz` | 公开 | 存活探针 | — |
| GET | `/readyz` | 公开 | 就绪探针（含 DB 连接检查） | `NOT_READY` |

## 5. 错误码契约

| 错误码 | 语义 | 触发场景 |
|---|---|---|
| `FORBIDDEN` | 越权访问（HTTP 403） | 学生访问运营接口；无会话访问受保护写操作 |
| `UNAUTHORIZED` | 未登录（HTTP 401） | 匿名加购 / 下单 / 评价 |
| `DUPLICATE_REVIEW` | 重复评价 | 同一订单同一人再次评价 |
| `ORDER_NOT_COMPLETED` | 订单未完成 | 订单未达 `COMPLETED` 即评价 |
| `INVALID_TARGET` | 投诉对象非法 | 商品/卖家不存在或非本订单关联 |
| `NOT_FOUND` | 资源不存在 | 商品/订单/工单 id 无效 |
| `NOT_READY` | 未就绪 | DB 不可用或迁移未完成 |
| `INVALID_STATE` | 非法状态迁移 | 订单状态机非法迁移（沿用上游契约） |

金额一律整数分；任何接口不得返回浮点金额或原样敏感字段（学号、手机号脱敏）。

## 6. 验收归属

| 验收编号 | 覆盖需求 | 归属切片 | 对应验证 |
|---|---|---|---|
| AC-07 | FR-09 / FR-10 | P2.T8 | `node --test test/review-complaint.test.mjs` |
| AC-11 | FR-15 | P2.T12 | `node --test test/ui-smoke.test.mjs` |
| AC-09 | FR-13（本区块投诉/评价接口越权） | P2.T8 / P2.T12 | `node --test test/permission-403.test.mjs` |
| AC-13 / AC-12 | NFR-07 / FR-16（评价、投诉、会话跨重启持久化） | 本区块 + 上游 | `node --test test/persistence.test.mjs`、`test/health-restart.test.mjs` |

上游已覆盖的验收（AC-01 ~ AC-06、AC-08、AC-10、AC-12~AC-15 中与本区块无关项）由对应上游切片负责，本区块只负责保证组合后不回归。

## 7. 非破坏性恢复约束

- 若本区块对上游共享 schema 或共享模块接口的整合失败，回退前必须先在 `refs/orchestrator-backup/` 下创建恢复快照（`ReworkLoop`）。
- 本区块新增的评价 / 投诉表迁移必须幂等（`CREATE TABLE IF NOT EXISTS`），不得破坏上游已存在的账号/会话、商品/库存、订单/支付表。

## 8. 本地验收证据要求

- 本区块交付以真实生产源码为准：`src/review/p2-t8-impl.mjs`、`src/web/server.mjs` 必须可被 `node --check` 通过，并通过各自 `__selfcheck` 自检。
- 禁止以 `*.deliverable.md` 说明文件代替实现；测试文件统一放 `test/`，本契约文档本身不包含测试。

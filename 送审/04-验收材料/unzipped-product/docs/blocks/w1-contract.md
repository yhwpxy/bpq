# W1 区块契约 — 校园二手交易平台 · 第 1 波对外接口

> 区块主 DEV 统一入口（P2.W1.LEAD）。本文件是本波区块对外唯一契约，下游区块与其他角色只需读取本文件，无需了解区块内部结构（1 个任务切片 P2.T13）。

## 1. 定位与范围

本区块（Wave 1）负责校园二手交易平台核心业务链路的落地，覆盖：

```
发布商品 → 搜索浏览 → 下单支付 → 交付评价 → 运营治理
```

本区块对外只暴露一个契约。区块内部自由拆分、调整不改变外部接口。上游为阶段 1 已验证的共享契约（`src/shared/**`），下游为自动化验收切片（`test/**`，由验收侧持有，本区块不写测试文件）。

### 1.1 上游共享契约（复用而非重建）

本区块直接依赖以下共享契约，术语与常量严格沿用（不另起别名）：

- `src/shared/constants.mjs` — 订单六态状态机与合法迁移表（`ORDER_STATUS`/`ORDER_TRANSITIONS`）、角色（`ROLES`）、商品/支付/退款/投诉状态、业务错误码（`ERROR_CODES`）、金额精度常量（`CENTS_PER_YUAN`）、图片/会话/投诉时限常量。
- `src/shared/error-code.mjs` — 统一数值业务错误码 `ErrorCode`、HTTP 状态映射 `HttpStatusForErrorCode`、稳定消息 `ErrorMessage`、领域异常 `DomainError`。
- `src/shared/**` 其余接口边界实现（阶段 1 已交付并 `node --check` 通过）。

统一术语表（工程宪法命名契约）：
- **EnrollmentTicket**：原子名额锁定凭证；在本域映射为「学号唯一绑定的账号注册幂等凭证」，禁止重复绑定同一学号。
- **JournalEntry**：复式记账分录（整数最小货币单位），本域金额一律以「整数分」存储与运算。
- **ReworkLoop**：有界返工回滚环，失败先建恢复引用，再重开下游门禁。
- **TwinGraph**：孪生图，本契约即其 W1 分支的对外边界说明。

## 2. 对外接口

### 2.1 进程与运行入口

- 根目录 `package.json`：
  - `"start": "node src/web/server.mjs"`
  - `"test": "node --test"`（测试文件位于 `test/**/*.test.mjs`，由验收切片提供/执行）
  - `"engines": { "node": ">=24" }`（基线 Node.js 24，支持内置 `node:sqlite`）
- `src/web/server.mjs` 尊重 `PORT`（默认 3000）与 `HOST`（默认 0.0.0.0）。
- 数据源由环境变量 `DB_PATH` 指定，启动时执行幂等 schema 迁移；缺省回退到本地临时文件路径（生产需显式指定）。

### 2.2 HTTP 页面（浏览器可操作，真实 HTML）

| 路由 | 说明 |
|---|---|
| `GET /` | 首页（含入口导航） |
| `GET /products` | 商品列表；必须含**可提交**搜索/筛选表单，关键词字段名为 `keyword`，提交后真实过滤 SQLite |
| `GET /products/:id` | 商品详情 |
| `GET /cart` | 购物车（未登录引导登录） |
| `GET /orders` | 订单列表（未登录引导登录） |
| `GET /profile` | 个人中心；含浏览器可提交登录表单（字段名 `studentId`、`name`）与登录按钮，登录后建立会话 |

### 2.3 健康与就绪检查

- `GET /healthz` — 存活检查（进程存活即 200）。
- `GET /readyz` — 就绪检查（SQLite 可读写、迁移完成即 200，否则 503）。

### 2.4 API 接口族（REST，JSON）

接口按角色鉴权（FR-13）：学生（student）不得访问运营（admin）接口，越权返回 403 并追加审计日志。

| 域 | 接口（示意，以最终实现为准） | 关键语义 |
|---|---|---|
| 认证 | `POST /api/auth/register`、`POST /api/auth/login`、`POST /api/auth/refresh`、`POST /api/auth/logout` | 学号唯一绑定，签发可刷新会话令牌（持久化或带签名无状态令牌） |
| 商品 | `POST /api/products`、`GET /api/products`、`GET /api/products/:id`、`PATCH /api/products/:id` | 发布（标题/描述/成色/价格/校区 + 最多 9 张图，单张 ≤5MB，自动压缩） |
| 搜索 | `GET /api/products`（query: `keyword`/`category`/`department`/`priceMin`/`priceMax`/`sort`） | 基于 SQLite 索引查询，不进程内过滤 |
| 购物车/下单 | `POST /api/cart`、`POST /api/orders` | SQLite 写事务内原子预占库存；不足明确拒绝 |
| 订单 | `GET /api/orders`、`GET /api/orders/:id`、`POST /api/orders/:id/cancel` | 六态状态机，非法迁移返回错误码 |
| 支付 | `POST /api/payments/callback` | 校验签名 + 按回调令牌持久化幂等去重 |
| 退款 | `POST /api/refunds` | 按订单金额与已发货状态计算可退金额；失败入补偿队列并告警 |
| 消息 | `POST /api/orders/:id/messages`、`GET /api/orders/:id/messages` | 按订单隔离，不跨订单可见 |
| 评价 | `POST /api/orders/:id/reviews` | 交易完成后互评，影响信用分，每单每人一次 |
| 投诉 | `POST /api/complaints` | 投诉工单，超时限自动升级运营管理员 |
| 运营 | `POST /api/admin/products/:id/audit`、`POST /api/admin/products/:id/takedown`、`GET /api/admin/dashboard` | 审核/下架记录操作原因与操作人；日维度看板（成交量/活跃用户数/GMV/投诉处理时长），SQLite 聚合查询 |
| 审计 | `GET /api/audit?orderId=` | 只追加，按订单号检索 |

### 2.5 结构化日志（NFR-06）

关键路径（下单、支付、退款）必须输出可回放的结构化 JSON 日志，字段至少包含：`ts`、`level`、`event`、`orderId`（如有）、`paymentToken`/`refundId`、`actor`、`before`/`after`、`traceId`。

## 3. 输入输出

### 3.1 输入

- 阶段 1 已验证共享契约：`src/shared/constants.mjs`、`src/shared/error-code.mjs` 及 `src/shared/**` 接口边界。
- 环境变量：`DB_PATH`（必需，真实 SQLite 路径）、`PORT`、`HOST`、`NODE_ENV`。
- 已批准需求清单（22 项 FR/NFR，见上游摘要，其中 NFR-06 为本节点指定主需求）。

### 3.2 输出

- `src/**` 真实可运行实现（Web 服务 + 业务模块 + SQLite 持久化/迁移）。
- `package.json`、`README.md`（含启动命令）。
- 本契约文档 `docs/blocks/w1-contract.md`。
- 测试文件由验收切片落在 `test/**`，本区块不产出测试文件。

## 4. 错误码（沿用共享契约，不重定义）

业务错误码采用两套并存的共享定义（均由 `src/shared` 提供，本区块只消费不新建）：

### 4.1 字符串错误码（`src/shared/constants.mjs` 的 `ERROR_CODES`）

| 错误码 | HTTP | 语义 |
|---|---|---|
| `INVALID_STATE_TRANSITION` | 400 | 非法订单状态迁移（FR-05） |
| `FORBIDDEN` | 403 | 越权（学生访问运营接口，FR-13） |
| `UNAUTHORIZED` | 401 | 未登录 / 会话失效 |
| `OUT_OF_STOCK` | 409 | 库存不足（明确拒绝，不静默改价，FR-04） |
| `DUPLICATE` | 409 | 重复绑定学号 / 重复评价等幂等冲突 |
| `NOT_FOUND` | 404 | 资源不存在 |
| `VALIDATION` | 400 | 参数/字段校验失败 |
| `PAYMENT_SIGNATURE` | 400 | 支付回调签名校验失败（FR-06） |
| `REFUND_FAILED` | 500 | 退款失败，进入补偿队列（FR-07） |

### 4.2 数值错误码（`src/shared/error-code.mjs` 的 `ErrorCode`）

| 错误码 | 数值 | HTTP | 语义 |
|---|---|---|---|
| `STUDENT_ID_ALREADY_BOUND` | 2001 | 409 | 学号重复绑定 |
| `INVALID_SESSION_TOKEN` | 2002 | 401 | 会话令牌无效 |
| `SESSION_EXPIRED` | 2003 | 401 | 会话过期 |
| `SESSION_REVOKED` | 2004 | 401 | 会话已撤销 |
| `STOCK_INSUFFICIENT` | 3001 | 409 | 库存不足 |
| `PRODUCT_NOT_AVAILABLE` | 3002 | 409 | 商品不可用（未发布/已下架） |
| `IMAGE_TOO_LARGE` | 3003 | 400 | 单图超过 5MB |
| `IMAGE_COUNT_EXCEEDED` | 3004 | 400 | 图片超过 9 张 |
| `INVALID_ORDER_STATE_TRANSITION` | 4001 | 409 | 非法订单状态迁移 |
| `PAYMENT_SIGNATURE_INVALID` | 5001 | 400 | 支付签名无效 |
| `PAYMENT_DUPLICATE_CALLBACK` | 5002 | 200 | 幂等去重命中（不重复入账/发货） |
| `PAYMENT_AMOUNT_MISMATCH` | 5003 | 400 | 支付金额不匹配 |
| `REFUND_NOT_ALLOWED` | 6001 | 409 | 不可退（按订单金额/已发货状态） |
| `REFUND_AMOUNT_INVALID` | 6002 | 400 | 退款金额非法 |
| `DUPLICATE_REVIEW` | 7001 | 409 | 同一订单同一人重复评价 |
| `REVIEW_NOT_ALLOWED` | 7002 | 409 | 未达可评价状态 |
| `AUDIT_WRITE_FAILED` | 8001 | 500 | 审计追加失败 |

具体枚举以 `src/shared/constants.mjs` 与 `src/shared/error-code.mjs` 为准。

## 5. 关键不变量（本波必须满足）

1. **真实持久化（NFR-07）**：账号/会话、商品/库存、订单/支付、购物车、评价/投诉、审计全部存于 `node:sqlite` 管理的 SQLite 文件；启动幂等迁移；至少含账号/会话、商品/库存、订单/支付三张以上用户表；禁止进程内 Map/数组、JSON 文件、localStorage 或 `sampleProducts()` 作为唯一数据源；重启后状态可恢复。
2. **事务与并发（NFR-03/NFR-05）**：下单、取消、支付回调、退款必须在 SQLite 写事务内完成；20 并发下单不超卖、不重复入账，用多连接/并发请求证明，不用进程内全局锁代替数据库约束。
3. **金额精度（NFR-02）**：所有金额以整数分（`CENTS_PER_YUAN = 100`）存储与运算，禁止浮点参与金额运算。
4. **订单状态机（FR-05）**：六态（pending_payment / paid / pending_delivery / completed / after_sale / cancelled），仅 `ORDER_TRANSITIONS` 合法边，非法迁移返回错误码。
5. **支付幂等（FR-06）**：回调验签 + 回调令牌持久化去重；重启后重复回调不重复入账/发货。
6. **搜索（FR-03/NFR-01）**：SQLite 索引查询 + 组合筛选 + 排序；万级商品 p95 < 300ms。
7. **鉴权与审计（FR-13/FR-14）**：按角色鉴权，越权 403 并记审计；审计只追加，可检索。
8. **敏感字段加密（NFR-04）**：手机号、学号加密存储，接口响应不原样返回。
9. **浏览器契约（FR-15）**：五个页面 + 可提交登录表单 + `keyword` 搜索表单；未登录引导登录。
10. **结构化日志（NFR-06，本节点主需求）**：下单/支付/退款关键路径可回放结构化日志。

## 6. 验收归属

验收命令统一由自动化验收切片执行，本区块通过提供真实实现与可运行入口来满足。验收映射：

| 验收 | 命令 | 本区块负责实现 |
|---|---|---|
| AC-01..AC-15 | `node --test test/*.test.mjs` | `src/**` 真实实现（含 `src/web/server.mjs`、SQLite 迁移、业务模块） |

本区块（P2.W1.LEAD / P2.T13）**不写测试文件**，测试由验收切片持有；但必须保证所有测试所依赖的模块路径、HTTP 路由、`DB_PATH`/`PORT`/`HOST` 环境变量契约、字段名（`keyword`、`studentId`、`name`）与错误码契约与上游一致。

## 7. 非功能性边界

- 校内自提，不接第三方物流；单图 ≤5MB，存储水平可扩展；支付使用沙箱环境，不引入付费第三方服务。
- 文件行数控制（单文件 ≤300 行），便于分片协作与审校。

## 8. 变更与恢复（ReworkLoop）

任何回退操作必须先创建 `refs/orchestrator-backup/...` 非破坏性恢复快照，再重开下游门禁；不自行判定通过，命令退出码 != 0 或领域术语漂移告警未解决即视为失败。

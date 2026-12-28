# 校园二手交易平台（v2 · 多角色交易闭环）

> 发布闲置 → 搜索浏览 → 下单支付（沙箱）→ 卖家发货 → 确认收货 → 双方评价 → 投诉/运营治理 → 审计。
> 账号、会话、商品、图片、库存、购物车、订单、支付、评价、投诉、站内消息、审计日志全部持久化到 SQLite（Node.js 24 内置 `node:sqlite`），尊重 `DB_PATH`，启动时幂等迁移，空库自动预置种子商品。

> 本 `src/web/**` 页面层在编排器产物（v1，112 文件 / 70 用例 / 15 条 AC）基础上做了一次**人工加厚**：新增卖家中心、运营后台、沙箱支付、评价、投诉、站内消息与订单状态流转；v1 的 15 条 AC、70 个用例与独立浏览器门禁保持全绿，并新增 `test/marketplace-v2.test.mjs`（3 项端到端用例）。

## 环境要求

- Node.js >= 24（使用内置 `node:sqlite` 与原生 `node --test`，无第三方依赖）

## 一键运行

```bash
npm start
```

`npm start` 等价于 `node src/web/server.mjs`，默认监听 `0.0.0.0:3000`。可通过环境变量覆盖：

- `PORT`：监听端口，默认 3000
- `HOST`：监听地址，默认 0.0.0.0
- `DB_PATH`：SQLite 数据库文件路径，默认 `data.sqlite`（启动时执行幂等 schema 迁移）

启动后浏览器打开：

| 页面 | 说明 |
| --- | --- |
| `/` | 首页：在售统计、最新上架、分类入口 |
| `/products` | 商品列表：`keyword` 搜索 + 院系/分类/价格区间筛选 + 排序，可加入购物车 |
| `/products/:id` | 商品详情：图片、卖家信用分、加购、评价列表、举报入口 |
| `/cart` | 购物车（未登录引导登录） |
| `/orders` | 我的订单：去支付/取消/确认收货/申请售后/评价/联系卖家 |
| `/pay/:id` | 收银台（沙箱支付，幂等入账） |
| `/seller` | 卖家中心：发布商品（最多 3 张图片，浏览器端压缩后存 SQLite）、我的商品上下架、待发货订单发货 |
| `/admin` | 运营后台（学号 `admin` 登录）：GMV/订单/用户看板、近 7 天成交趋势图、商品审核/下架、投诉工单、售后处理、审计日志 |
| `/messages` | 站内消息：按订单隔离的买卖双方会话 |
| `/complaints` | 我的投诉与处理结果 |
| `/profile` | 个人中心 / 登录（学号 `studentId` + 姓名 `name`；学号填 `admin` 为运营管理员演示账号） |

健康检查接口：

- `GET /healthz`  存活探针，返回 `{ "status": "ok" }`
- `GET /readyz`   就绪探针，校验 SQLite 可读，返回 `{ "status": "ready" }`

## 角色与演示路径

1. **卖家**：登录（任意学号+姓名）→ `/seller` 发布商品（含图片）→ 状态为「待审核」。
2. **运营管理员**：`/profile` 用学号 `admin` + 任意姓名登录 → `/admin` 审核通过（或驳回/下架，写审计）→ 看板数字与趋势图更新。
3. **买家**：`/products` 搜索 → 加购 → `/cart` 提交订单 → `/pay/:id` 沙箱支付 → 卖家 `/seller` 发货 → 买家 `/orders` 确认收货 → 评价（5 星 + 文字，商品详情展示）。
4. **投诉/消息**：商品详情页提交投诉 → 运营后台处理；`/orders` 里「联系卖家」进入按订单隔离的会话。
5. **订单状态机**：`pending_payment 待付款 → paid 已付款 → pending_delivery 待交付 → completed 已完成`，以及 `after_sale 售后中`、`cancelled 已取消`（取消回补库存）。

## 自动化验收测试

```bash
npm test    # node --test --test-force-exit --test-timeout=30000（Node 自动发现 test/*.test.mjs）
```

- 15 个 AC 测试文件（`test/auth.test.mjs` … `test/search-performance.test.mjs`）对应规格 15 条验收标准，共 70 个用例
- `test/marketplace-v2.test.mjs`：v2 多角色闭环 3 个端到端用例（共 73 个用例）

## 目录结构

```text
src/web/       HTTP 服务入口、页面渲染、布局样式、SQLite 迁移（server.mjs / pages.mjs / layout.mjs / db.mjs）
src/shared/    共享 schema（14 张业务表：账号/会话/商品/图片/库存/购物车/订单/支付/评价/投诉/消息/审计）
src/auth|cart|catalog|order|payment|review|search|admin|data|ops|security|notice/   领域模块
test/          15 个 AC 测试文件 + marketplace-v2.test.mjs
scripts/       启动脚本
```

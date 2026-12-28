# 校园二手交易平台 v2 · 多波次原生 CLI Agent 线程

## Goal
在隔离 git worktree 中用原生 OpenCode CLI Agent 线程并行完成两个独立模块（前端「相似商品推荐」区块、领域层相似商品查询模块），再集成复用并补齐端到端测试，最后由门禁统一验证。

## Functional Requirements
- FR-01: 商品详情页 /products/:id 在「商品评价」卡片下方展示「相似商品推荐」区块：从 SQLite 查询与当前商品同分类（category 相同）、状态为 published、id 不同的其它商品，按价格升序最多 3 件，以链接卡片（标题 + 价格）渲染；没有同分类其它商品时不显示该区块。只修改 src/web/** 内文件。
- FR-02: 在 src/search/related.mjs 新增导出函数 findSimilarProducts(db, productId, limit = 3)：查询与 productId 同 category、status='published'、id 不同的商品，按 price_cents 升序最多 limit 件，返回 [{id, title, priceCents}]；并在 test/search-related.test.mjs 写单元测试（临时 SQLite 文件、真实查询）。只新增/修改这两个文件。
- FR-03: 商品详情页的相似商品推荐改为复用 src/search/related.mjs 的 findSimilarProducts（查询逻辑单一来源），移除页面内联的重复 SQL；新增端到端测试 test/similar-products.test.mjs（启动真实 src/web/server.mjs + 临时 DB_PATH：同分类有其它已发布商品时详情页出现「相似商品推荐」并列出；无同分类商品时不出现该区块）。只修改 src/web/pages.mjs 与 test/similar-products.test.mjs。

## Acceptance Criteria
- AC-01: Given 前端相似商品推荐区块完成 When 执行 `node --test --test-force-exit --test-timeout=30000 test/ui-smoke.test.mjs test/marketplace-v2.test.mjs` Then 退出码为 0
- AC-02: Given 领域模块 findSimilarProducts 与其单元测试完成 When 执行 `node --test --test-force-exit --test-timeout=30000 test/search-related.test.mjs` Then 退出码为 0
- AC-03: Given 详情页复用 findSimilarProducts 且端到端测试完成 When 执行 `node --test --test-force-exit --test-timeout=30000 test/ui-smoke.test.mjs test/marketplace-v2.test.mjs test/search-related.test.mjs test/similar-products.test.mjs` Then 退出码为 0

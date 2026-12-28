# 校园二手交易平台 v2 · 原生 CLI Agent 线程

## Goal
在隔离 git worktree 中，用原生 OpenCode CLI Agent 线程为校园二手交易平台 v2 的商品详情页新增「相似商品推荐」区块，并保持既有页面与测试全部通过。

## Functional Requirements
- FR-01: 商品详情页 /products/:id 在「商品评价」卡片下方展示「相似商品推荐」区块：从 SQLite 查询与当前商品同分类（category 相同）、状态为 published、id 不同的其它商品，按价格升序最多 3 件，以链接卡片（标题 + 价格）渲染；没有同分类其它商品时不显示该区块。只修改 src/web/** 内的文件。

## Acceptance Criteria
- AC-01: Given 已交付的校园集市 v2 产物 When 执行 `node --test --test-force-exit --test-timeout=30000 test/ui-smoke.test.mjs test/marketplace-v2.test.mjs` Then 退出码为 0

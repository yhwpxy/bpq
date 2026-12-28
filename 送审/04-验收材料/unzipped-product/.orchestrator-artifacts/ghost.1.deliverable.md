# GHOST.1 — /readyz 响应契约对齐（AC-12）

## 修复内容
- 文件：`src/web/server.mjs`
- 位置：`handle()` 内 `GET /readyz` 分支

## 改动（仅 1 行）
```diff
-    res.end(JSON.stringify({ ready }));
+    res.end(JSON.stringify({ status: ready ? 'ready' : 'not_ready' }));
```
- HTTP 200 时返回 `{"status":"ready"}`（数据库探测成功）
- HTTP 503 时返回 `{"status":"not_ready"}`（数据库探测失败）
- `GET /healthz` 保持 `{"status":"ok"}` 不变，未改动其它文件/路由/样式/页面行为。

## 自检
- `node --test test/health-restart.test.mjs`：退出码 0，2 项用例全部通过（含 /readyz deepEqual `{status:'ready'}` 断言与重启恢复）。

#!/usr/bin/env bash
# 启动包装脚本：等价于 npm start，尊重 PORT/HOST/DB_PATH 环境变量。
set -euo pipefail
cd "$(dirname "$0")/.."
exec node src/web/server.mjs

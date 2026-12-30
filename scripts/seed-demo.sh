#!/usr/bin/env bash
# 示例数据脚本包装器：调用 scripts/seed-demo.mjs 走真实 HTTP API 生成测试数据（密码 test@1234）。
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if ! command -v node >/dev/null 2>&1; then
  echo "需要 Node.js 运行 seed-demo.mjs（或直接用 curl 调用 POST /api/v1/admin/seed）。" >&2
  exit 2
fi
exec node "${SCRIPT_DIR}/seed-demo.mjs" "$@"

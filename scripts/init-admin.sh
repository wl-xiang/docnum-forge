#!/usr/bin/env bash
# 空库初始化脚本（Linux / macOS）：调用单文件二进制内置 init-admin 命令，不直接写数据库。
set -euo pipefail

NAME="admin"
PASSWORD=""
DISPLAY_NAME="系统管理员"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TARGET_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --name) NAME="$2"; shift 2 ;;
    --password) PASSWORD="$2"; shift 2 ;;
    --display-name) DISPLAY_NAME="$2"; shift 2 ;;
    --dir) TARGET_DIR="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

EXE="${TARGET_DIR}/docnum-hub"
if [[ ! -x "${EXE}" ]]; then
  EXE="${TARGET_DIR}/bin/docnum-hub"
fi
if [[ ! -x "${EXE}" ]]; then
  echo "未找到可执行二进制 docnum-hub（检查 ${TARGET_DIR}/docnum-hub 或 ${TARGET_DIR}/bin/docnum-hub），请先执行 make build。" >&2
  exit 2
fi

TARGET_DIR="$(dirname "${EXE}")"
GENERATED=0
if [[ -z "${PASSWORD}" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    PASSWORD="$(openssl rand -hex 8)A1"
  else
    PASSWORD="$(date +%s%N | sha256sum | head -c 12)A1"
  fi
  GENERATED=1
fi

export DOCNUM_EXE_DIR="${TARGET_DIR}"
"${EXE}" init-admin --name "${NAME}" --password "${PASSWORD}" --display-name "${DISPLAY_NAME}"

if [[ "${GENERATED}" -eq 1 ]]; then
  echo "[init-admin] 随机生成的初始密码（仅显示一次，请立即保存并登录后修改）：${PASSWORD}"
fi
echo "[init-admin] 初始化完成。启动 ${EXE} 后使用账号 ${NAME} 登录。"

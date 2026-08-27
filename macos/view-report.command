#!/bin/zsh
set -u

APP_DIR="$HOME/Library/Application Support/ClashTrafficMonitor"
NODE_PATH="$(command -v node || true)"
if [[ -z "$NODE_PATH" || ! -f "$APP_DIR/report.js" ]]; then
  echo "尚未安装 Clash 流量统计程序。"
else
  "$NODE_PATH" "$APP_DIR/report.js" "$@"
fi
echo
read -k 1 "?按任意键关闭..."


#!/bin/zsh
set -eu

LABEL="com.local.clash-traffic-monitor"
PLIST_PATH="$HOME/Library/LaunchAgents/$LABEL.plist"

launchctl bootout "gui/$UID/$LABEL" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"

echo "已停止并移除自动启动。"
echo "统计数据仍保留在：$HOME/Library/Application Support/ClashTrafficMonitor"


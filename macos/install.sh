#!/bin/zsh
set -eu

LABEL="com.local.clash-traffic-monitor"
SOURCE_DIR="${0:A:h:h}"
APP_DIR="$HOME/Library/Application Support/ClashTrafficMonitor"
DATA_DIR="$APP_DIR/data"
PLIST_PATH="$HOME/Library/LaunchAgents/$LABEL.plist"

NODE_PATH="$(command -v node || true)"
if [[ -z "$NODE_PATH" ]]; then
  echo "未找到 Node.js。请先安装 Node.js 22.5 或更高版本。"
  exit 1
fi
if ! "$NODE_PATH" -e "require('node:sqlite')" >/dev/null 2>&1; then
  echo "当前 Node.js 不包含 node:sqlite，请升级到 Node.js 22.5 或更高版本。"
  exit 1
fi

SOCKET_PATH="${MIHOMO_SOCKET:-/tmp/verge/verge-mihomo.sock}"
mkdir -p "$APP_DIR" "$DATA_DIR" "$HOME/Library/LaunchAgents"
ditto "$SOURCE_DIR/monitor.js" "$APP_DIR/monitor.js"
ditto "$SOURCE_DIR/report.js" "$APP_DIR/report.js"
ditto "$SOURCE_DIR/self-test.js" "$APP_DIR/self-test.js"
ditto "$SOURCE_DIR/dashboard-server.js" "$APP_DIR/dashboard-server.js"
ditto "$SOURCE_DIR/dashboard" "$APP_DIR/dashboard"

plutil -create xml "$PLIST_PATH"
plutil -insert Label -string "$LABEL" "$PLIST_PATH"
plutil -insert ProgramArguments -json "[\"$NODE_PATH\",\"$APP_DIR/monitor.js\"]" "$PLIST_PATH"
plutil -insert EnvironmentVariables -json "{\"MIHOMO_SOCKET\":\"$SOCKET_PATH\"}" "$PLIST_PATH"
plutil -insert RunAtLoad -bool true "$PLIST_PATH"
plutil -insert KeepAlive -bool true "$PLIST_PATH"
plutil -insert ThrottleInterval -integer 10 "$PLIST_PATH"
plutil -insert StandardOutPath -string "$DATA_DIR/launchd.out.log" "$PLIST_PATH"
plutil -insert StandardErrorPath -string "$DATA_DIR/launchd.err.log" "$PLIST_PATH"

launchctl bootout "gui/$UID/$LABEL" >/dev/null 2>&1 || true
launchctl bootstrap "gui/$UID" "$PLIST_PATH"
launchctl kickstart -k "gui/$UID/$LABEL"

sleep 7
echo "安装位置：$APP_DIR"
echo "控制 Socket：$SOCKET_PATH"
"$NODE_PATH" "$APP_DIR/self-test.js"
echo
"$NODE_PATH" "$APP_DIR/report.js"
echo
echo "动态看板：http://127.0.0.1:8787"

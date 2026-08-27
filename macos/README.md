# macOS 安装

适用于 Clash Verge Rev，默认读取其 Unix Socket：`/tmp/verge/verge-mihomo.sock`。

要求：Node.js 22.5 或更高版本，并且包含内置 `node:sqlite`。

## 安装

在终端进入本目录的上一级，然后执行：

```text
chmod +x macos/install.sh macos/uninstall.sh macos/view-report.command
./macos/install.sh
```

安装程序会复制文件到 `~/Library/Application Support/ClashTrafficMonitor`，并创建当前用户的 LaunchAgent。它不会修改 Clash 配置。

安装完成后，在浏览器打开 `http://127.0.0.1:8787` 查看动态看板。

如果实际 Socket 路径不同：

```text
MIHOMO_SOCKET=/实际路径/verge-mihomo.sock ./macos/install.sh
```

## 查看与卸载

- 双击 `view-report.command` 查看当天报告。
- 执行 `./macos/uninstall.sh` 停止并移除自动启动；数据库会保留。

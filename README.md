# Clash 每日流量统计

本工具只读取 Windows 本机 Clash Verge/Mihomo 的命名管道，不开放网络端口、不读取订阅、不上传数据，也不修改代理规则。

![Clash 流量看板](docs/dashboard-overview.png)

## 数据内容

- 每天的上传、下载和总量
- `DIRECT`、`MESL` 和被拒绝的连接
- Windows 进程名
- 目标域名或 IP
- Mihomo 总流量与已分类流量的采样差额

数据库保存在 `data/traffic.sqlite`，日志保存在 `data/monitor.log`。

## 查看报告

Windows 双击 `windows/Clash流量看板.url`（或 `windows/open-dashboard.cmd`）打开动态看板：`http://127.0.0.1:8787`。页面每 5 秒刷新，支持开始/结束日期与 1/3/7/14/30 天预设双向联动、线路环形占比、代理/直连双折线趋势、分路线软件和域名前 10 排行，以及代理流量提醒。点击排行中的软件可查看其访问域名，点击域名可反查来源软件。1～3 天范围在时段数据覆盖完整时按 15 分钟显示，否则自动回退为按天显示；7 天及以上按天显示。15 分钟明细从升级后开始记录，旧数据仍按天展示；缺失时段会断开折线，避免跨空档误连。

看板按本机 MESL 流量估算 50 GB 套餐进度，不访问服务商控制台。每次在服务商侧提前重置后，点击“从现在重新计量”即可更新本地基线；这个操作不会删除历史流量数据。

Windows 后台采集和每分钟健康检查均通过无窗口方式启动，不会周期性弹出命令行窗口。

也可以双击 `windows/view-report.cmd` 查看文字版报告，或在命令行传入日期：

```text
windows\view-report.cmd 2026-08-27
```

如果修改程序后需要重启，请运行 `windows/restart-windows.ps1`。不要只在任务计划程序里点“结束”，否则 Windows 可能留下已隐藏的子进程。

Windows 使用两个当前用户任务：`Clash Traffic Monitor` 负责常驻采集，`Clash Traffic Monitor Watchdog` 每分钟检查进程和页面健康状态，异常时自动恢复。

首次配置可运行 `windows/install.ps1`；它会创建两个当前用户任务并执行页面健康检查。`windows/uninstall.ps1` 会停止进程并移除任务，但保留 SQLite 数据库。

## 目录结构

- 根目录：Windows/macOS 共用的采集、SQLite、报表和动态页面代码
- `windows/`：Windows 安装、常驻、守护、重启和查看入口
- `macos/`：macOS LaunchAgent 安装、卸载和查看入口

## 统计口径

程序每 50 毫秒读取一次活动连接，每 5 秒写入 SQLite。首次启动只建立当前连接基线，不把启动前的流量算入当天。Mihomo 的总流量同时用于计算采样差额；持续时间短于采样间隔的连接仍可能形成少量差额。

当前 Windows 配置只有一个代理供应商 MESL，因此所有非 `DIRECT`、非 `REJECT` 的策略组流量（包括 AI、Google、Final）都归入 `MESL`。

程序也支持 macOS，默认读取 `/tmp/verge/verge-mihomo.sock`。如果 Clash Verge 使用其他 Unix Socket，可通过 `MIHOMO_SOCKET` 环境变量指定。

仪表盘默认只监听 `127.0.0.1:8787`，局域网中的其他设备无法访问，也不会上传统计数据。可通过 `DASHBOARD_PORT` 环境变量修改端口。

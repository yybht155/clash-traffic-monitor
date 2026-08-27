# Clash 每日流量统计

本工具只读取 Windows 本机 Clash Verge/Mihomo 的命名管道，不开放网络端口、不读取订阅、不上传数据，也不修改代理规则。

## 数据内容

- 每天的上传、下载和总量
- `DIRECT`、`MESL` 和被拒绝的连接
- Windows 进程名
- 目标域名或 IP
- Mihomo 总流量与已分类流量的采样差额

数据库保存在 `data/traffic.sqlite`，日志保存在 `data/monitor.log`。

## 查看报告

双击 `view-report.cmd` 查看今天。也可以在命令行传入日期：

```text
view-report.cmd 2026-08-27
```

如果修改程序后需要重启，请运行 `restart-windows.ps1`。不要只在任务计划程序里点“结束”，否则 Windows 可能留下已隐藏的子进程。

## 统计口径

程序每 50 毫秒读取一次活动连接，每 5 秒写入 SQLite。首次启动只建立当前连接基线，不把启动前的流量算入当天。Mihomo 的总流量同时用于计算采样差额；持续时间短于采样间隔的连接仍可能形成少量差额。

当前 Windows 配置只有一个代理供应商 MESL，因此所有非 `DIRECT`、非 `REJECT` 的策略组流量（包括 AI、Google、Final）都归入 `MESL`。

程序也支持 macOS，默认读取 `/tmp/verge/verge-mihomo.sock`。如果 Clash Verge 使用其他 Unix Socket，可通过 `MIHOMO_SOCKET` 环境变量指定。

$ErrorActionPreference = 'SilentlyContinue'

$mainTaskName = 'Clash Traffic Monitor'
$watchdogTaskName = 'Clash Traffic Monitor Watchdog'
$windowsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $windowsDir
$lockPath = Join-Path $root 'data\monitor.lock'

Stop-ScheduledTask -TaskName $watchdogTaskName
Stop-ScheduledTask -TaskName $mainTaskName
if (Test-Path -LiteralPath $lockPath) {
    $collectorPid = [int](Get-Content -LiteralPath $lockPath -Raw)
    Stop-Process -Id $collectorPid -Force
    Remove-Item -LiteralPath $lockPath -Force
}
Unregister-ScheduledTask -TaskName $watchdogTaskName -Confirm:$false
Unregister-ScheduledTask -TaskName $mainTaskName -Confirm:$false

Write-Host '已停止采集并移除 Windows 自动启动任务。'
Write-Host "统计数据库仍保留在：$(Join-Path $root 'data\traffic.sqlite')"

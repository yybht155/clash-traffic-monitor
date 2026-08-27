$ErrorActionPreference = 'Stop'

$mainTaskName = 'Clash Traffic Monitor'
$watchdogTaskName = 'Clash Traffic Monitor Watchdog'
$windowsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $windowsDir
$nodePath = 'C:\Program Files\nodejs\node.exe'
$lockPath = Join-Path $root 'data\monitor.lock'

if (-not (Test-Path -LiteralPath $nodePath)) {
    throw '未找到 Node.js：C:\Program Files\nodejs\node.exe'
}

& $nodePath -e "require('node:sqlite')"
if ($LASTEXITCODE -ne 0) {
    throw '当前 Node.js 不包含 node:sqlite，请升级到 Node.js 22.5 或更高版本。'
}

Stop-ScheduledTask -TaskName $watchdogTaskName -ErrorAction SilentlyContinue
Stop-ScheduledTask -TaskName $mainTaskName -ErrorAction SilentlyContinue
if (Test-Path -LiteralPath $lockPath) {
    $oldPid = [int](Get-Content -LiteralPath $lockPath -Raw)
    Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
}

$taskUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $taskUser -LogonType Interactive -RunLevel Limited
$mainSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$mainAction = New-ScheduledTaskAction -Execute 'C:\Windows\System32\wscript.exe' -Argument ('"' + (Join-Path $windowsDir 'start-hidden.vbs') + '"')
$mainTrigger = New-ScheduledTaskTrigger -AtLogOn -User $taskUser
Register-ScheduledTask -TaskName $mainTaskName -Action $mainAction -Trigger $mainTrigger -Principal $principal -Settings $mainSettings -Description '本地统计 Clash/Mihomo 每日 DIRECT 与 MESL 流量' -Force | Out-Null

$watchdogSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 1) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$watchdogAction = New-ScheduledTaskAction -Execute 'C:\Windows\System32\wscript.exe' -Argument ('"' + (Join-Path $windowsDir 'watchdog-hidden.vbs') + '"')
$watchdogTrigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddSeconds(20) -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
Register-ScheduledTask -TaskName $watchdogTaskName -Action $watchdogAction -Trigger $watchdogTrigger -Principal $principal -Settings $watchdogSettings -Description '每分钟检查 Clash 流量统计进程和本地看板，异常时恢复' -Force | Out-Null

Start-ScheduledTask -TaskName $mainTaskName
Start-Sleep -Seconds 8
$health = Invoke-RestMethod -Uri 'http://127.0.0.1:8787/healthz' -TimeoutSec 3
if ($health.ok -ne $true) {
    throw '动态看板健康检查失败。'
}

Write-Host '安装完成：http://127.0.0.1:8787'
Get-ScheduledTask -TaskName $mainTaskName, $watchdogTaskName | Select-Object TaskName, State

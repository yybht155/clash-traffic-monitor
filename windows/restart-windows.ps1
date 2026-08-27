$ErrorActionPreference = 'Stop'

$taskName = 'Clash Traffic Monitor'
$windowsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $windowsDir
$lockPath = Join-Path $root 'data\monitor.lock'

Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1

if (Test-Path -LiteralPath $lockPath) {
    $collectorPid = [int](Get-Content -LiteralPath $lockPath -Raw)
    Stop-Process -Id $collectorPid -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
}

Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 3
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName, State


$ErrorActionPreference = 'SilentlyContinue'

$taskName = 'Clash Traffic Monitor'
$windowsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $windowsDir
$lockPath = Join-Path $root 'data\monitor.lock'
$dashboardPort = if ($env:DASHBOARD_PORT) { [int]$env:DASHBOARD_PORT } else { 8787 }
$healthy = $false
$collectorPid = 0

if (Test-Path -LiteralPath $lockPath) {
    $collectorPid = [int](Get-Content -LiteralPath $lockPath -Raw)
    if (Get-Process -Id $collectorPid -ErrorAction SilentlyContinue) {
        try {
            $response = Invoke-RestMethod -Uri "http://127.0.0.1:$dashboardPort/healthz" -TimeoutSec 3
            $healthy = $response.ok -eq $true
        }
        catch {
            $healthy = $false
        }
    }
}
if (-not $healthy) {
    if ($collectorPid) {
        Stop-Process -Id $collectorPid -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
    Start-ScheduledTask -TaskName $taskName
}

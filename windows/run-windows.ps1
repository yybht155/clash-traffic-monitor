$ErrorActionPreference = 'Stop'

$windowsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $windowsDir
$nodePath = 'C:\Program Files\nodejs\node.exe'
$monitorPath = Join-Path $root 'monitor.js'

try {
    & $nodePath $monitorPath
    exit $LASTEXITCODE
}
catch {
    Write-Error $_
    exit 1
}


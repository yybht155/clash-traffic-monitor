$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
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


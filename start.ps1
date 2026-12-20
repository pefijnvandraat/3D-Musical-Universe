<#
.SYNOPSIS
  Builds the Music Universe 3D web app and starts it together with the separation service.

.DESCRIPTION
  One command for everyday use. The web app is built once (or again with -Rebuild) and the
  Python service serves it, so everything runs on a single address: http://127.0.0.1:8000

.EXAMPLE
  .\start.ps1               # build if needed, then start
  .\start.ps1 -Rebuild      # rebuild the web app after code changes
  .\start.ps1 -Gpu          # install the NVIDIA CUDA build of PyTorch first
  .\start.ps1 -Port 8001
#>
param(
  [int]$Port = 8000,
  [switch]$Rebuild,
  [switch]$Gpu
)

$ErrorActionPreference = 'Stop'
$frontend = Join-Path $PSScriptRoot 'frontend'
$dist = Join-Path $frontend 'dist\index.html'

if ($Rebuild -or -not (Test-Path $dist)) {
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'Node.js 20 or newer is required to build the web app.' }
  Push-Location $frontend
  try {
    if (-not (Test-Path 'node_modules')) {
      npm install
      if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
    }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw 'Building the web app failed.' }
  } finally { Pop-Location }
}

Write-Host "Open http://127.0.0.1:$Port in Chrome or Edge once the service has started."
& (Join-Path $PSScriptRoot 'backend\start.ps1') -Port $Port -Gpu:$Gpu

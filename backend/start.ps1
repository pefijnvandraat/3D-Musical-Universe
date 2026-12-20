<#
.SYNOPSIS
  Starts the Music Universe 3D separation service (FastAPI + Demucs).

.EXAMPLE
  .\start.ps1               # first run creates .venv and installs everything
  .\start.ps1 -Port 8001
  .\start.ps1 -Install      # reinstall / update the Python packages
  .\start.ps1 -Gpu          # install the NVIDIA CUDA build of PyTorch first
#>
param(
  [int]$Port = 8000,
  [string]$BindHost = '127.0.0.1',
  [switch]$Install,
  [switch]$Gpu
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$python = Join-Path $PSScriptRoot '.venv\Scripts\python.exe'
if (-not (Test-Path $python)) {
  Write-Host 'Creating the Python environment (.venv)...'
  if (Get-Command py -ErrorAction SilentlyContinue) { py -3 -m venv .venv } else { python -m venv .venv }
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the Python environment. Install Python 3.10-3.12 first.' }
  $Install = $true
}

if ($Install -or $Gpu) {
  & $python -m pip install --upgrade pip
  if ($Gpu) {
    Write-Host 'Installing PyTorch with CUDA support...'
    & $python -m pip install torch --index-url https://download.pytorch.org/whl/cu128
    if ($LASTEXITCODE -ne 0) { throw 'Installing the CUDA build of PyTorch failed.' }
  }
  & $python -m pip install -r requirements.txt
  if ($LASTEXITCODE -ne 0) { throw 'Installing the backend requirements failed.' }
}

if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Warning 'FFmpeg was not found. WAV, FLAC, OGG and MP3 still work; install FFmpeg for M4A, AAC, OPUS and WMA.'
}

Write-Host "Starting the separation service on http://${BindHost}:$Port (press Ctrl+C to stop)"
& $python -m uvicorn main:app --host $BindHost --port $Port

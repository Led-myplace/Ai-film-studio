# Promptreel installer for Windows. Double-click install.bat, which runs this file.
# -Local installs and checks everything except the website, without questions. The automatic test on GitHub uses it.
param([switch]$Local)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Write-Host "`nPromptreel installer`n====================" -ForegroundColor Yellow
if (-not $env:PROMPTREEL_HOME) { $env:PROMPTREEL_HOME = Join-Path $env:USERPROFILE 'Promptreel' }
$apps = Join-Path $env:PROMPTREEL_HOME 'apps'
New-Item -ItemType Directory -Force $apps | Out-Null
$uv = Join-Path $apps 'uv.exe'
$env:UV_PYTHON_INSTALL_DIR = Join-Path $apps 'python'
$env:UV_CACHE_DIR = Join-Path $apps 'uv-cache'
$python = Join-Path $apps 'env\Scripts\python.exe'

if (-not (Test-Path $uv)) {
  Write-Host 'Getting Python ready (no changes to your system)...'
  $zip = Join-Path $apps 'uv.zip'
  Invoke-WebRequest 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip' -OutFile $zip -UseBasicParsing
  Expand-Archive $zip $apps -Force
  Remove-Item $zip
}
function Run { & $args[0] $args[1..($args.Length - 1)]; if ($LASTEXITCODE -ne 0) { throw "This step failed: $($args -join ' ')" } }
try {
  if (-not (Test-Path $python)) { Run $uv venv --quiet --python 3.12 --managed-python (Join-Path $apps 'env') }
  Run $uv pip install --quiet --python $python -r (Join-Path $PSScriptRoot 'agent\requirements.txt')
  Set-Location (Join-Path $PSScriptRoot 'agent')
  if ($Local) { Run $python -m promptreel setup --local; exit 0 }
  & $python -m promptreel setup
  if ($LASTEXITCODE -eq 0) {
    Write-Host "`nStarting Promptreel. Closing the Promptreel window stops it." -ForegroundColor Yellow
    Start-Process (Join-Path $PSScriptRoot 'start.bat')
  }
} catch {
  Write-Host "`n$($_.Exception.Message)`nYou can run the installer again. It carries on from where it stopped." -ForegroundColor Red
  if ($Local) { exit 1 }
}
Read-Host "`nPress Enter to close this window"

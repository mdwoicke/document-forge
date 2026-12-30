# Delivery Forge launcher: checks Node, installs and builds on first run, then starts the server.
# Usage: .\start.ps1 [-Port 4850]
param(
  [int]$Port = 0
)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host 'Node.js is not installed or not on PATH. Install Node.js 22.6 or later from https://nodejs.org, then run this again.' -ForegroundColor Red
  exit 1
}
$version = (& node -v).Trim()
$parts = $version.TrimStart('v').Split('.')
$major = [int]$parts[0]
$minor = [int]$parts[1]
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 6)) {
  Write-Host "Delivery Forge needs Node.js 22.6 or later; this computer has $version. Install a newer Node.js from https://nodejs.org, then run this again." -ForegroundColor Red
  exit 1
}

if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules'))) {
  Write-Host 'Installing packages (first run only)...'
  & npm install
  if ($LASTEXITCODE -ne 0) { Write-Host 'npm install failed. Check the messages above and your network connection.' -ForegroundColor Red; exit 1 }
}

if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'web\dist\index.html'))) {
  if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'web\package.json')) {
    Write-Host 'Building the web app (first run only)...'
    & npm run build
    if ($LASTEXITCODE -ne 0) { Write-Host 'The web build failed. Check the messages above.' -ForegroundColor Red; exit 1 }
  } else {
    Write-Host 'The web app folder is missing, so only the API will be available.' -ForegroundColor Yellow
  }
}

# The port goes through the environment: PowerShell can drop the "--" that npm needs to pass arguments on.
if ($Port -gt 0) { $env:FORGE_PORT = "$Port" }
& npm start
exit $LASTEXITCODE

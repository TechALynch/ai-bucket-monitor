<#
  Stops the AI Bucket Monitor server cleanly (asks it to shut down with the local token it wrote
  at startup), falling back to ending the process if it does not respond. It only ever ends a
  process that is verifiably this app's server (see ServerProcess.ps1).
#>
# -NoPause: exit without the short pause (used by the /aiusage Claude Code skill).
param([switch]$NoPause)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ServerProcess.ps1')
$DataDir = if ($env:ABM_DATA_DIR) { $env:ABM_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'AIBucketMonitor' }
$RuntimeDir = Join-Path $DataDir 'runtime'
$pidFile = Join-Path $RuntimeDir 'server.pid'
$tokenFile = Join-Path $RuntimeDir 'shutdown.token'
$urlFile = Join-Path $RuntimeDir 'server.url'

function Remove-RuntimeFiles {
  foreach ($f in @($pidFile, $tokenFile, $urlFile)) { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue }
}
function Finish([string]$Message, [string]$Color, [int]$Code = 0) {
  Write-Host "  $Message" -ForegroundColor $Color
  if (-not $NoPause) { Start-Sleep -Seconds 2 }
  exit $Code
}

Write-Host ''
$url = $null
if (Test-Path -LiteralPath $urlFile) {
  try { $url = (Get-Content -LiteralPath $urlFile -Raw).Trim(); [void][uri]$url } catch { $url = $null }
}
$port = 4829
if ($env:ABM_PORT -match '^\d+$') { $port = [int]$env:ABM_PORT }
if ($url) { $port = ([uri]$url).Port } else { $url = "http://127.0.0.1:$port" }

# Our server: the recorded one, or (when the pid file is missing or stale) the one on the port,
# for example a server whose startup failed half-way.
$recorded = Get-RecordedServer $pidFile
$listener = Get-OurServerOnPort $port
$target = if ($recorded) { $recorded } else { $listener }
if (-not $target) {
  Remove-RuntimeFiles
  Finish 'AI Bucket Monitor is not running.' 'Yellow'
}

$stopped = $false
if (Test-Path -LiteralPath $tokenFile) {
  $token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
  try {
    # Send the token only to the server that proves it already knows it (see Start-AIBucketMonitor.ps1).
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $challenge = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $health = Invoke-RestMethod -Uri "$url/api/health?challenge=$challenge" -TimeoutSec 3 -UseBasicParsing
    $hmac = [Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($token))
    $expected = -join ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("abm-health:$(([uri]$url).Port):$challenge")) | ForEach-Object { $_.ToString('x2') })
    if (-not (($health.proof -is [string]) -and ($health.proof -ceq $expected))) { throw 'not our server' }
    Invoke-RestMethod -Method Post -Uri "$url/api/internal/shutdown" -Headers @{ 'X-Shutdown-Token' = $token } `
      -ContentType 'application/json' -Body '{}' -TimeoutSec 5 -UseBasicParsing | Out-Null
    for ($i = 0; $i -lt 50; $i++) {
      if (-not (Get-Process -Id $target -ErrorAction SilentlyContinue)) { $stopped = $true; break }
      Start-Sleep -Milliseconds 200
    }
  } catch {
    # Not answering, or not proving itself: end the verified process below.
  }
}

if (-not $stopped) {
  Stop-Process -Id $target -Force -ErrorAction SilentlyContinue
  # A process that was just ended can still be listed for a moment; wait for it to go.
  for ($i = 0; $i -lt 25; $i++) {
    if (-not (Get-Process -Id $target -ErrorAction SilentlyContinue)) { $stopped = $true; break }
    Start-Sleep -Milliseconds 200
  }
}
# A second server of ours on the port (two were started at once): end it too.
if ($listener -and $listener -ne $target) { Stop-Process -Id $listener -Force -ErrorAction SilentlyContinue }
Remove-RuntimeFiles

if ($stopped) {
  Finish 'AI Bucket Monitor stopped.' 'Green'
}
Finish "Could not stop AI Bucket Monitor (process $target). Check Task Manager." 'Red' 1

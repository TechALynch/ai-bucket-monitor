<#
  Stops the AI Bucket Monitor server cleanly (asks it to shut down with the local token it wrote
  at startup), falling back to ending the process if it does not respond.
#>
# -NoPause: exit without the short pause (used by the /aiusage Claude Code skill).
param([switch]$NoPause)
$ErrorActionPreference = 'Stop'
$DataDir = if ($env:ABM_DATA_DIR) { $env:ABM_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'AIBucketMonitor' }
$RuntimeDir = Join-Path $DataDir 'runtime'
$pidFile = Join-Path $RuntimeDir 'server.pid'
$tokenFile = Join-Path $RuntimeDir 'shutdown.token'
$urlFile = Join-Path $RuntimeDir 'server.url'

Write-Host ''
if (-not (Test-Path -LiteralPath $pidFile)) {
  Write-Host '  AI Bucket Monitor is not running.' -ForegroundColor Yellow
  if (-not $NoPause) { Start-Sleep -Seconds 2 }
  exit 0
}

$serverPid = [int](Get-Content -LiteralPath $pidFile -Raw).Trim()
$stopped = $false

if ((Test-Path -LiteralPath $tokenFile) -and (Test-Path -LiteralPath $urlFile)) {
  $token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
  $url = (Get-Content -LiteralPath $urlFile -Raw).Trim()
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
    for ($i = 0; $i -lt 25; $i++) {
      if (-not (Get-Process -Id $serverPid -ErrorAction SilentlyContinue)) { $stopped = $true; break }
      Start-Sleep -Milliseconds 200
    }
  } catch {
    # Server not answering; fall through to ending the process.
  }
}

if (-not $stopped) {
  $p = Get-Process -Id $serverPid -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') {
    Stop-Process -Id $serverPid -Force
    $stopped = $true
  } elseif (-not $p) {
    $stopped = $true
  }
  foreach ($f in @($pidFile, $tokenFile, $urlFile)) { Remove-Item -LiteralPath $f -ErrorAction SilentlyContinue }
}

if ($stopped) {
  Write-Host '  AI Bucket Monitor stopped.' -ForegroundColor Green
} else {
  Write-Host "  Could not stop process $serverPid. It may belong to another program; check Task Manager." -ForegroundColor Red
}
if (-not $NoPause) { Start-Sleep -Seconds 2 }

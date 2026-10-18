<#
  AI Bucket Monitor launcher.
  Installs dependencies on first run, builds the dashboard when its source changed, starts the
  local server in the background (127.0.0.1 only), waits until it answers, and opens your browser.

  Usage:  .\scripts\Start-AIBucketMonitor.ps1 [-Port 4829] [-NoBrowser] [-Rebuild]
                                              [-Browser default|chrome] [-ChromeProfile Default] [-Quiet]

  -Browser chrome   open in Google Chrome (falls back to the default browser if Chrome is missing)
  -ChromeProfile    Chrome profile folder name, e.g. "Default" or "Profile 1"
  -Quiet            no console pauses; problems are shown in a message box (used by the desktop icon)
#>
param(
  [int]$Port = 4829,
  [switch]$NoBrowser,
  [switch]$Rebuild,
  [ValidateSet('default', 'chrome')][string]$Browser = 'default',
  [string]$ChromeProfile = '',
  [switch]$Quiet,
  # Never wait for a keypress or pause before exiting (used by the /aiusage Claude Code skill).
  [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'ServerProcess.ps1')
Set-Location -LiteralPath $AppRoot
try { $Host.UI.RawUI.WindowTitle = 'AI Bucket Monitor' } catch { }

$DataDir = if ($env:ABM_DATA_DIR) { $env:ABM_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'AIBucketMonitor' }
$RuntimeDir = Join-Path $DataDir 'runtime'
$LogDir = Join-Path $DataDir 'logs'
$Url = "http://127.0.0.1:$Port"

function Write-Step([string]$Message) { Write-Host "  > $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "  $Message" -ForegroundColor Green }
function Stop-WithError([string]$Message) {
  Write-Host ''
  Write-Host "  $Message" -ForegroundColor Red
  Write-Host ''
  if ($Quiet) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($Message, 'AI Bucket Monitor', 'OK', 'Error') | Out-Null
  } else {
    if (-not $NoPause) { Read-Host '  Press Enter to close' }
  }
  exit 1
}

function Find-Chrome {
  foreach ($key in @('HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe',
                     'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe')) {
    $p = (Get-ItemProperty -Path $key -ErrorAction SilentlyContinue).'(default)'
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  foreach ($p in @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
                   "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
                   "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe")) {
    if ($p -and (Test-Path -LiteralPath $p)) { return $p }
  }
  return $null
}

function Test-Health {
  try {
    $r = Invoke-RestMethod -Uri "$Url/api/health" -TimeoutSec 2 -UseBasicParsing
    return ($r.app -eq 'ai-bucket-monitor')
  } catch {
    return $false
  }
}

# Confirms the server on the port is the one this Windows account started: only it knows the
# shutdown token in our data folder, so only it can answer the challenge. Checked before the
# browser is handed a setup code or a sign-in link. The port is part of the proof, so a program
# on this port can't pass by relaying the challenge to our server on another port.
function Test-OurServer {
  $tokenFile = Join-Path $RuntimeDir 'shutdown.token'
  if (-not (Test-Path -LiteralPath $tokenFile)) { return $false }
  try {
    $key = [Text.Encoding]::UTF8.GetBytes((Get-Content -LiteralPath $tokenFile -Raw).Trim())
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $challenge = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    $r = Invoke-RestMethod -Uri "$Url/api/health?challenge=$challenge" -TimeoutSec 2 -UseBasicParsing
    $hmac = [Security.Cryptography.HMACSHA256]::new($key)
    $expected = -join ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("abm-health:${Port}:$challenge")) | ForEach-Object { $_.ToString('x2') })
    return (($r.proof -is [string]) -and ($r.proof -ceq $expected))
  } catch {
    return $false
  }
}

function Open-Dashboard {
  if ($NoBrowser) { return }
  $target = $Url + '/'
  $codeFile = Join-Path $DataDir 'setup-code.txt'
  if (Test-Path -LiteralPath $codeFile) {
    $code = (Get-Content -LiteralPath $codeFile -Raw).Trim()
    if ($code) {
      Write-Host ''
      Write-Host "  First-time setup code: $code" -ForegroundColor Yellow
      Write-Host '  (The browser opens with it filled in. You will create your admin password.)'
      Write-Host "  It is also saved in $codeFile"
      $target = "$Url/#setup=$code"
    }
  } else {
    # "No password on this laptop": trade the token only this Windows account can read for a
    # single-use sign-in link that expires in 2 minutes, so the token itself never reaches the
    # browser or its history. When that mode is off the server says so and the normal page opens.
    $tokenFile = Join-Path $RuntimeDir 'local.token'
    if (Test-Path -LiteralPath $tokenFile) {
      $token = (Get-Content -LiteralPath $tokenFile -Raw).Trim()
      if ($token -match '^[A-Za-z0-9_-]{16,128}$') {
        try {
          $link = Invoke-RestMethod -Method Post -Uri "$Url/api/internal/launch-link" -Headers @{ 'X-Local-Token' = $token } `
            -ContentType 'application/json' -Body '{}' -TimeoutSec 3 -UseBasicParsing
          if ($link.nonce -match '^[A-Za-z0-9_-]{16,128}$') { $target = "$Url/#local=$($link.nonce)" }
        } catch { }
      }
    }
  }
  $chrome = $null
  if ($Browser -eq 'chrome') { $chrome = Find-Chrome }
  if ($chrome) {
    $chromeArgs = @()
    if ($ChromeProfile) { $chromeArgs += "--profile-directory=`"$ChromeProfile`"" }
    $chromeArgs += $target
    Start-Process -FilePath $chrome -ArgumentList $chromeArgs
  } else {
    Start-Process $target
  }
}

Write-Host ''
Write-Host '  AI Bucket Monitor' -ForegroundColor White
Write-Host '  -----------------'

# 1. Node.js 24.7+ (built-in SQLite, Argon2id and TypeScript support are required).
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Stop-WithError 'Node.js is not installed. Install Node.js 24 (LTS) from https://nodejs.org, then run this launcher again.'
}
$nodeVersion = (& node -p 'process.versions.node').Trim()
if ([version]$nodeVersion -lt [version]'24.7.0') {
  Stop-WithError "Node.js $nodeVersion is too old. AI Bucket Monitor needs Node.js 24.7 or newer (https://nodejs.org)."
}

# 1b. If the app folder moved, re-point the desktop icon (keeping its Chrome profile).
try {
  $lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'AI Bucket Monitor.lnk'
  if (Test-Path -LiteralPath $lnkPath) {
    $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnkPath)
    if ($sc.Arguments -notlike "*$AppRoot*") {
      $m = [regex]::Match($sc.Arguments, 'chrome\s+"([^"]*)"')
      $iconArgs = @{ ChromeProfile = $(if ($m.Success) { $m.Groups[1].Value } else { '' }) }
      if ($sc.Arguments -notmatch '\schrome\b') { $iconArgs.Browser = 'default' }
      & (Join-Path $PSScriptRoot 'Create-DesktopShortcut.ps1') @iconArgs | Out-Null
    }
  }
} catch { }

# 2. Already running? Just open it (after checking it really is this account's server).
if (Test-Health) {
  if (Test-OurServer) {
    Write-Ok "Already running at $Url"
    Open-Dashboard
    if (-not $Quiet -and -not $NoPause) { Start-Sleep -Seconds 2 }
    exit 0
  }
  $stray = Get-OurServerOnPort $Port
  if (-not $stray) {
    Stop-WithError "Something else is answering on port $Port, and it can't prove it is the AI Bucket Monitor this Windows account started. Close that program, or restart the PC, then try again."
  }
  # Ours, but it can't prove itself (its startup didn't finish, or it's an older version): replace it.
  Write-Step "Restarting an AI Bucket Monitor server that didn't start properly (process $stray)..."
  Stop-Process -Id $stray -Force -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 20 -and (Test-Health); $i++) { Start-Sleep -Milliseconds 250 }
}

# An installed copy comes with its dashboard built and its packages in place, and never downloads or
# builds anything. (A source checkout has vite.config.ts; the installer doesn't ship it.)
$indexHtml = Join-Path $AppRoot 'dist\index.html'
$installedCopy = -not (Test-Path -LiteralPath (Join-Path $AppRoot 'vite.config.ts'))
if ($installedCopy -and -not ((Test-Path -LiteralPath $indexHtml) -and (Test-Path -LiteralPath (Join-Path $AppRoot 'node_modules')))) {
  Stop-WithError 'Some of AI Bucket Monitor''s program files are missing. Run its installer again to repair it; your data is kept.'
}

# 3. Dependencies (source checkout, first run only).
if (-not $installedCopy -and -not (Test-Path -LiteralPath (Join-Path $AppRoot 'node_modules'))) {
  Write-Step 'Installing dependencies (first run only, about a minute)...'
  & npm ci --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { Stop-WithError 'Dependency installation failed. Check your internet connection and run the launcher again.' }
}

# 4. Build the dashboard if it is missing or its source changed (source checkout only).
$needBuild = (-not $installedCopy) -and ($Rebuild -or -not (Test-Path -LiteralPath $indexHtml))
if (-not $installedCopy -and -not $needBuild) {
  $builtAt = (Get-Item -LiteralPath $indexHtml).LastWriteTimeUtc
  $inputs = @('src', 'shared', 'public') | ForEach-Object { Join-Path $AppRoot $_ } | Where-Object { Test-Path -LiteralPath $_ }
  $newer = Get-ChildItem -LiteralPath $inputs -Recurse -File | Where-Object { $_.LastWriteTimeUtc -gt $builtAt } | Select-Object -First 1
  foreach ($f in @('index.html', 'vite.config.ts', 'package.json')) {
    $p = Join-Path $AppRoot $f
    if ((Test-Path -LiteralPath $p) -and (Get-Item -LiteralPath $p).LastWriteTimeUtc -gt $builtAt) { $newer = $p }
  }
  if ($newer) { $needBuild = $true }
}
if ($needBuild) {
  Write-Step 'Building the dashboard...'
  # --no: use the vite that "npm ci" installed, and never fetch one from the registry.
  & npx --no -- vite build --logLevel warn
  if ($LASTEXITCODE -ne 0) { Stop-WithError 'The dashboard build failed. Run "npm run build" in this folder to see details.' }
}

# 5. Start the server in the background (no window). Logs go to data\logs.
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
$outLog = Join-Path $LogDir 'server.log'
$errLog = Join-Path $LogDir 'server.err.log'
foreach ($log in @($outLog, $errLog)) {
  if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 5MB) {
    Move-Item -LiteralPath $log -Destination "$log.old" -Force
  }
}

Write-Step "Starting the local server on $Url ..."
$env:ABM_PORT = "$Port"
# Never inherit settings that would change what the server accepts.
Remove-Item Env:\ABM_FIXTURES, Env:\ABM_HOST, Env:\ABM_EXTRA_HOSTS -ErrorAction SilentlyContinue
# Nor a Claude desktop session's own variables (when started from Claude Code): with them, the
# Claude Code CLI would report that session's sign-in instead of its own.
Get-ChildItem Env: | Where-Object { $_.Name -match '^(CLAUDE|ANTHROPIC)' -and $_.Name -ne 'CLAUDE_CONFIG_DIR' } |
  ForEach-Object { Remove-Item -LiteralPath "Env:\$($_.Name)" -ErrorAction SilentlyContinue }
# Start through a hidden cmd.exe that does its own log redirection. The server then owns its own
# hidden console and shares no handles with this window, so closing this window never stops it.
# The full path to server\index.ts lets the scripts recognise this server later (ServerProcess.ps1).
$nodeLine = '""' + $nodeCmd.Source + '" --disable-warning=ExperimentalWarning "' + (Join-Path $AppRoot 'server\index.ts') + '" 1>>"' + $outLog + '" 2>>"' + $errLog + '""'
$proc = Start-Process -FilePath $env:ComSpec -ArgumentList "/d /c $nodeLine" `
  -WorkingDirectory $AppRoot -WindowStyle Hidden -PassThru

# 6. Wait until it answers.
$deadline = (Get-Date).AddSeconds(25)
$up = $false
while ((Get-Date) -lt $deadline) {
  if (Test-Health) { $up = $true; break }
  if ($proc.HasExited) { break }
  Start-Sleep -Milliseconds 300
}
if (-not $up) {
  $tail = ''
  if (Test-Path -LiteralPath $errLog) { $tail = (Get-Content -LiteralPath $errLog -Tail 8) -join "`n  " }
  if (-not $tail -and (Test-Path -LiteralPath $outLog)) { $tail = (Get-Content -LiteralPath $outLog -Tail 8) -join "`n  " }
  Stop-WithError "The server did not start. Last log lines:`n  $tail`n`n  Full logs: $LogDir"
}
if (-not (Test-OurServer)) {
  Stop-WithError "Something else is answering on port $Port, and it can't prove it is the AI Bucket Monitor this Windows account started. If an older version of AI Bucket Monitor is running, double-click `"Stop AI Bucket Monitor.cmd`" and try again. Otherwise close that program, or restart the PC."
}

$serverPid = ''
$pidFile = Join-Path $RuntimeDir 'server.pid'
if (Test-Path -LiteralPath $pidFile) { $serverPid = (Get-Content -LiteralPath $pidFile -Raw).Trim() }
Write-Ok "Running at $Url  (process $serverPid)"
Open-Dashboard
Write-Host ''
Write-Host '  The server keeps running after you close this window.'
Write-Host '  To stop it, double-click "Stop AI Bucket Monitor.cmd".'
Write-Host ''
if (-not $Quiet -and -not $NoPause) { Start-Sleep -Seconds 6 }

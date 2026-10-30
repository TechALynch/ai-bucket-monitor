<#
  AI Bucket Monitor launcher.
  Installs dependencies on first run, builds the dashboard when its source changed, starts the
  local server in the background (127.0.0.1 only), waits until it answers, and opens your browser.

  Usage:  .\scripts\Start-AIBucketMonitor.ps1 [-Port 4829] [-NoBrowser] [-Rebuild]
                                              [-Browser default|chrome] [-ChromeProfile Default] [-Quiet]
                                              [-DataDir <folder>]

  -Browser chrome   open in Google Chrome (falls back to the default browser if Chrome is missing)
  -ChromeProfile    Chrome profile folder name, e.g. "Default" or "Profile 1"
  -Quiet            no console pauses; problems are shown in a message box (used by the desktop icon)
  -DataDir          the data folder, like the ABM_DATA_DIR environment variable

  Run from inside a packaged app (the Claude desktop app's Code tab, for example), it hands the whole
  start to the Windows desktop instead, because Windows would give the server a separate data folder
  there. See server\lib\packageContainer.ts.
#>
param(
  [int]$Port = 4829,
  [switch]$NoBrowser,
  [switch]$Rebuild,
  [ValidateSet('default', 'chrome')][string]$Browser = 'default',
  [string]$ChromeProfile = '',
  [switch]$Quiet,
  # Never wait for a keypress or pause before exiting (used by the /aiusage Claude Code skill).
  [switch]$NoPause,
  [string]$DataDir = '',
  # Set when this run was handed to the Windows desktop on purpose: never hand it over again.
  [switch]$ViaDesktop,
  # The Windows event that ends this run (tray Exit, AIBucketMonitor.exe --exit).
  [string]$StopEvent = ''
)

$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'ServerProcess.ps1')
# -DataDir is ABM_DATA_DIR on the command line: a start handed to the Windows desktop can't carry
# environment variables. The server started below inherits it.
if ($DataDir) { $env:ABM_DATA_DIR = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DataDir) }
# An installed copy comes with its dashboard built and its packages in place, and never downloads or
# builds anything. (A source checkout has vite.config.ts; the installer doesn't ship it.)
$installedCopy = -not (Test-Path -LiteralPath (Join-Path $AppRoot 'vite.config.ts'))
# A source checkout needs its own folder for npm and npx. An installed copy works from the home folder,
# so nothing it starts (the browser, say) keeps the program folder in use, which would stop the
# uninstaller removing it.
Set-Location -LiteralPath $(if ($installedCopy) { $HOME } else { $AppRoot })
try { $Host.UI.RawUI.WindowTitle = 'AI Bucket Monitor' } catch { }

$DataDir = if ($env:ABM_DATA_DIR) { $env:ABM_DATA_DIR } else { Join-Path $env:LOCALAPPDATA 'AIBucketMonitor' }
$RuntimeDir = Join-Path $DataDir 'runtime'
$LogDir = Join-Path $DataDir 'logs'
$Url = "http://127.0.0.1:$Port"

function Write-TrayLog([string]$Message) {
  try { Add-Content -LiteralPath (Join-Path $LogDir 'tray.log') -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') launcher: $Message" } catch { }
}

# This script must never outlive its job, whatever it is waiting on: a message box nobody saw, a
# hung system call or a program that doesn't answer. A second thread ends the process at the deadline,
# or at once when -StopEvent is signalled. A first run of a source checkout has packages to install.
# PowerShell won't exit before that thread has ended, so every way out goes through Exit-Launcher.
$watch = [hashtable]::Synchronized(@{ step = 'starting' })
$finished = New-Object Threading.ManualResetEvent($false)
trap { [void]$finished.Set(); break }
$stopSignal = New-Object Threading.ManualResetEvent($false)
if ($StopEvent) {
  try { $stopSignal = New-Object Threading.EventWaitHandle($false, [Threading.EventResetMode]::ManualReset, $StopEvent) } catch { Write-TrayLog "can't watch the stop event: $($_.Exception.Message)" }
}
$watchdog = [PowerShell]::Create()
[void]$watchdog.AddScript({
  param($ProcessId, $Stop, $Finished, $Seconds, $Watch, $File)
  $woke = [Threading.WaitHandle]::WaitAny([Threading.WaitHandle[]]@($Stop, $Finished), [TimeSpan]::FromSeconds($Seconds))
  if ($woke -eq 1) { return }
  $line = if ($woke -eq 0) { 'asked to stop' } else { "gave up after $Seconds seconds" }
  try { Add-Content -LiteralPath $File -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') launcher: $line while $($Watch.step)" } catch { }
  Stop-Process -Id $ProcessId -Force
}).AddArgument($PID).AddArgument($stopSignal).AddArgument($finished).AddArgument($(if ($installedCopy) { 150 } else { 1800 })).AddArgument($watch).AddArgument((Join-Path $LogDir 'tray.log'))
[void]$watchdog.BeginInvoke()

function Exit-Launcher([int]$Code) {
  [void]$finished.Set()
  exit $Code
}

function Write-Step([string]$Message) { Write-Host "  > $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "  $Message" -ForegroundColor Green }
function Stop-WithError([string]$Message) {
  Write-Host ''
  Write-Host "  $Message" -ForegroundColor Red
  Write-Host ''
  Write-TrayLog $Message
  $watch.step = 'showing a message'
  if ($Quiet) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($Message, 'AI Bucket Monitor', 'OK', 'Error') | Out-Null
  } else {
    if (-not $NoPause) { Read-Host '  Press Enter to close' }
  }
  Exit-Launcher 1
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

# One command-line argument, quoted the way PowerShell's -File and .NET programs read it back
# (CommandLineToArgvW rules): backslashes are doubled only before a quote.
function ConvertTo-WindowsArg([string]$Value) {
  if ($Value -ne '' -and $Value -notmatch '[\s"]') { return $Value }
  $sb = New-Object Text.StringBuilder
  [void]$sb.Append('"')
  $slashes = 0
  foreach ($ch in $Value.ToCharArray()) {
    if ($ch -eq '\') { $slashes++; continue }
    if ($ch -eq '"') { [void]$sb.Append('\' * ($slashes * 2 + 1)).Append('"') }
    else { [void]$sb.Append('\' * $slashes).Append($ch) }
    $slashes = 0
  }
  [void]$sb.Append('\' * ($slashes * 2)).Append('"')
  return $sb.ToString()
}

# Asks the running desktop (explorer.exe) to start a program: it then runs outside any package, with
# Explorer as its parent and Explorer's environment. Throws when there is no desktop to ask.
function Start-ViaDesktop([string]$File, [string[]]$Arguments, [int]$Show) {
  $desktop = $null
  # A few tries, in case Explorer is restarting.
  for ($i = 0; $i -lt 3 -and -not $desktop; $i++) {
    if ($i) { Start-Sleep -Seconds $i }
    $hwnd = 0
    $desktop = (New-Object -ComObject Shell.Application).Windows().FindWindowSW(0, $null, 8, [ref]$hwnd, 1) # SWC_DESKTOP, SWFO_NEEDDISPATCH
  }
  if (-not $desktop) { throw 'The Windows desktop (Explorer) is not running.' }
  $line = ($Arguments | ForEach-Object { ConvertTo-WindowsArg $_ }) -join ' '
  $desktop.Document.Application.ShellExecute($File, $line, $AppRoot, 'open', $Show)
}

function Open-Dashboard {
  if ($NoBrowser) { return }
  $watch.step = 'opening the browser'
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
$watch.step = 'checking Node.js'
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Stop-WithError 'Node.js is not installed. Install Node.js 24 (LTS) from https://nodejs.org, then run this launcher again.'
}
$nodeVersion = (& node -p 'process.versions.node').Trim()
if ([version]$nodeVersion -lt [version]'24.7.0') {
  Stop-WithError "Node.js $nodeVersion is too old. AI Bucket Monitor needs Node.js 24.7 or newer (https://nodejs.org)."
}

# 1a. Inside a packaged app (the Claude desktop app's Code tab, for example) Windows gives everything a
#     private copy of %LOCALAPPDATA%, so the server would get a separate data folder, and a browser
#     started from here would be inside too. Hand the whole start to the Windows desktop instead.
$watch.step = 'checking for a packaged app'
$container = $null
try {
  $probeOut = & $nodeCmd.Source --disable-warning=ExperimentalWarning (Join-Path $AppRoot 'server\lib\packageContainer.ts') $DataDir
  if ($LASTEXITCODE -eq 0 -and $probeOut) { $container = ConvertFrom-Json (@($probeOut)[-1]) }
} catch {
  $container = $null
}
# The check is a safeguard: when it gives no answer, start as before, but say so.
if (-not $container) { Write-Step 'Could not check whether this window runs inside a packaged app (such as the Claude desktop app); starting as usual.' }
if ($container -and $container.redirected) {
  $app = [string]$container.label
  if ($ViaDesktop) {
    Stop-WithError "AI Bucket Monitor was started through the Windows desktop, but Windows still runs it inside $app, where it would get a separate data folder. Start it from the Start menu or its desktop icon instead."
  }
  $trayExe = Join-Path $AppRoot 'AIBucketMonitor.exe'
  $useTray = (-not (Test-Path -LiteralPath (Join-Path $AppRoot 'vite.config.ts'))) -and (Test-Path -LiteralPath $trayExe)
  if ($useTray) {
    # The tray program checks this itself before it runs this script; if it is our parent, that check
    # failed, and handing back to it would go round in circles.
    $parentId = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID" -ErrorAction SilentlyContinue).ParentProcessId
    $parent = if ($parentId) { Get-Process -Id $parentId -ErrorAction SilentlyContinue } else { $null }
    if ($parent -and $parent.ProcessName -eq 'AIBucketMonitor') {
      Stop-WithError "AI Bucket Monitor is running inside $app, where it would get a separate data folder. Exit it from the tray icon, then start it from the Start menu or its desktop icon."
    }
  }
  # A program the desktop starts gets only what is stored for the account or the PC, not what was set in
  # this window: refuse rather than start a test copy without its settings (the tray host and
  # server\lib\packageContainer.ts use the same list; the build scripts' own settings are on it too, as the
  # app never reads them).
  $carried = @('ABM_PORT', 'ABM_DATA_DIR', 'ABM_NO_BROWSER', 'ABM_QUIET', 'ABM_FIXTURES', 'ABM_HOST', 'ABM_EXTRA_HOSTS',
    'ABM_RELEASE_DIR', 'ABM_ISCC', 'ABM_SIGN_PFX', 'ABM_SIGN_PFX_PASSWORD', 'ABM_SIGN_THUMBPRINT', 'ABM_SIGN_TIMESTAMP_URL',
    'ABM_NODE_LICENSE', 'ABM_STRICT_NODE_LICENSE')
  $lost = @(Get-ChildItem Env: | Where-Object { $_.Name -like 'ABM_*' -and $carried -notcontains $_.Name.ToUpperInvariant() } | Where-Object {
      $stored = [Environment]::GetEnvironmentVariable($_.Name, 'User')
      if ($null -eq $stored) { $stored = [Environment]::GetEnvironmentVariable($_.Name, 'Machine') }
      $stored -cne $_.Value
    } | ForEach-Object { $_.Name.ToUpperInvariant() } | Sort-Object)
  if ($lost.Count -gt 0) {
    Stop-WithError "This window runs inside $app, where Windows would give AI Bucket Monitor a separate data folder, and a start handed to the Windows desktop would not get these settings: $($lost -join ', '). Start it from a terminal outside $app, or clear them."
  }
  Write-Step "This window runs inside $app, where Windows would give AI Bucket Monitor a separate data folder."
  Write-Step 'Handing the start to the Windows desktop...'
  $watch.step = 'handing the start to the Windows desktop'
  # A server that already answers was not started by this hand-over: it may even run inside $app.
  $wasUp = Test-Health
  try {
    if ($useTray) {
      # An installed copy: its tray program starts the server, keeps it running and opens the dashboard.
      $trayArgs = @()
      if ($NoBrowser) { $trayArgs += '--no-browser' }
      $trayArgs += @('--port', "$Port")
      if ($env:ABM_DATA_DIR) { $trayArgs += @('--data-dir', $env:ABM_DATA_DIR) }
      $trayArgs += '--via-desktop'
      Start-ViaDesktop $trayExe $trayArgs 1
    } else {
      # A source checkout: this same script, outside, with the same settings. Problems then show in a
      # message box on the desktop.
      $selfArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $PSCommandPath, '-Port', "$Port")
      if ($env:ABM_DATA_DIR) { $selfArgs += @('-DataDir', $env:ABM_DATA_DIR) }
      if ($NoBrowser) { $selfArgs += '-NoBrowser' }
      if ($Rebuild) { $selfArgs += '-Rebuild' }
      $selfArgs += @('-Browser', $Browser)
      if ($ChromeProfile) { $selfArgs += @('-ChromeProfile', $ChromeProfile) }
      $selfArgs += @('-Quiet', '-NoPause', '-ViaDesktop')
      Start-ViaDesktop (Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe') $selfArgs 0
    }
  } catch {
    Stop-WithError "The Windows desktop did not take over the start ($($_.Exception.Message)). Start AI Bucket Monitor from the Start menu or its desktop icon instead."
  }
  # A first run of a source checkout installs packages and builds the dashboard before the server starts.
  $deadline = (Get-Date).AddSeconds($(if ($useTray) { 90 } else { 300 }))
  while ((Get-Date) -lt $deadline -and -not (Test-Health)) { Start-Sleep -Milliseconds 500 }
  if (-not (Test-Health)) {
    Stop-WithError "AI Bucket Monitor was handed to the Windows desktop but hasn't answered on $Url yet. Look for its tray icon or a message on the desktop, or check $LogDir."
  }
  $proven = $false
  for ($i = 0; $i -lt 20 -and -not ($proven = Test-OurServer); $i++) { Start-Sleep -Milliseconds 500 }
  if ($wasUp) { Write-Ok "Already running at $Url. If it was started from inside $app (with npm start in this window, for example), exit it and run this again." }
  elseif ($proven) { Write-Ok "Running at $Url, outside $app" }
  else { Write-Ok "Running at $Url, outside $app. (This window can't check the server: it may see an old private copy of the data folder.)" }
  if (-not $NoBrowser) { Write-Host '  The dashboard opens from the desktop.' }
  if (-not $Quiet -and -not $NoPause) { Start-Sleep -Seconds 3 }
  Exit-Launcher 0
}

# 1b. If the app folder moved, re-point the desktop icon (keeping its Chrome profile). Only a source
#     checkout's icon whose folder is gone counts: the installed app's icon, or one of another copy that
#     still exists (a second checkout, a worktree), is left alone.
try {
  $lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'AI Bucket Monitor.lnk'
  if (Test-Path -LiteralPath $lnkPath) {
    $sc = (New-Object -ComObject WScript.Shell).CreateShortcut($lnkPath)
    $iconVbs = [regex]::Match($sc.Arguments, '"([^"]*launch-hidden\.vbs)"')
    if ($sc.TargetPath -like '*\wscript.exe' -and $iconVbs.Success -and $sc.Arguments -notlike "*$AppRoot*" -and
        -not (Test-Path -LiteralPath $iconVbs.Groups[1].Value)) {
      $m = [regex]::Match($sc.Arguments, 'chrome\s+"([^"]*)"')
      $iconArgs = @{ ChromeProfile = $(if ($m.Success) { $m.Groups[1].Value } else { '' }) }
      if ($sc.Arguments -notmatch '\schrome\b') { $iconArgs.Browser = 'default' }
      & (Join-Path $PSScriptRoot 'Create-DesktopShortcut.ps1') @iconArgs | Out-Null
    }
  }
} catch { }

# 2. Already running? Just open it (after checking it really is this account's server).
$watch.step = 'checking the server'
if (Test-Health) {
  if (Test-OurServer) {
    Write-Ok "Already running at $Url"
    Open-Dashboard
    if (-not $Quiet -and -not $NoPause) { Start-Sleep -Seconds 2 }
    Exit-Launcher 0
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

$indexHtml = Join-Path $AppRoot 'dist\index.html'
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
$watch.step = 'starting the server'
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
Exit-Launcher 0

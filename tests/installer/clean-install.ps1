<#
  Installs, runs and uninstalls an AI Bucket Monitor installer on a machine that has never had the
  app, the way a user would, and records what happened.
  Copyright (c) 2026 AJACE Holdings LLC. MIT License (see LICENSE).

  It installs and removes the app for the current account, installs Claude Code and ends browser and
  terminal windows, so it only runs on a throwaway machine: a GitHub-hosted Windows runner.

  Results go to <Evidence>\results.md and results.json, with screenshots, logs and the dashboard's
  answers next to them. The script exits with 1 when any check failed.

  -ExpectedSha256 is the released installer's checksum (from SHA256SUMS.txt). Leave it out for an
  installer that was just built from the commit under test.

  -OlderInstaller is the installer of an earlier release. With it, the test ends with one more
  part: it installs that release, sets it up and changes a few settings, runs this installer over
  it while the app is running, and checks that the password, the settings and the data are still
  there. Leave it out and that part is not tested.
#>
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$ExpectedSha256 = '',
  [Parameter(Mandatory = $true)][string]$ExpectedVersion,
  [string]$OlderInstaller = '',
  [Parameter(Mandatory = $true)][string]$Evidence
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This test installs and removes software. It only runs on a GitHub-hosted runner.' }

New-Item -ItemType Directory -Force $Evidence | Out-Null
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Helper = Join-Path $PSScriptRoot 'dashboard-check.mjs'
# Node.js here is for the browser helper only. The app must run on the runtime it brought.
$HelperNode = (Get-Command node -ErrorAction Stop).Source
$env:PATH = (($env:PATH -split ';') | Where-Object { $_ -and ($_ -notmatch '(?i)\\nodejs(\\|$)|\\node\\\d|\\npm(\\|$)') }) -join ';'

$AppDir = Join-Path $env:LOCALAPPDATA 'Programs\AI Bucket Monitor'
$DataDir = Join-Path $env:LOCALAPPDATA 'AIBucketMonitor'
$TrayExe = Join-Path $AppDir 'AIBucketMonitor.exe'
$UninstKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{C831B7FD-5AD8-4ABD-9419-30911E0A5216}_is1'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$StartMenu = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\AI Bucket Monitor'
$DesktopIcon = Join-Path ([Environment]::GetFolderPath('Desktop')) 'AI Bucket Monitor.lnk'
$ClaudeDir = Join-Path $env:USERPROFILE '.claude'
$ClaudeExe = Join-Path $env:USERPROFILE '.local\bin\claude.exe'
$Url = 'http://127.0.0.1:4829'
$State = @{}

# ---------------------------------------------------------------------------------------------
# Results
# ---------------------------------------------------------------------------------------------

$Results = New-Object System.Collections.ArrayList

function Add-Result([string]$Phase, [string]$Name, [string]$Status, [string]$Detail) {
  [void]$Results.Add([pscustomobject]@{ phase = $Phase; name = $Name; status = $Status; detail = $Detail; at = (Get-Date).ToString('HH:mm:ss') })
  $line = '[{0}] {1}: {2}' -f $Status, $Phase, $Name
  if ($Detail) { $line += " -- $Detail" }
  Write-Host $line
}
function Check([string]$Phase, [string]$Name, $Ok, [string]$Detail = '') {
  if ($Ok) { Add-Result $Phase $Name 'PASS' $Detail } else { Add-Result $Phase $Name 'FAIL' $Detail }
}
function Info([string]$Phase, [string]$Name, [string]$Detail = '') { Add-Result $Phase $Name 'INFO' $Detail }
function Skip([string]$Phase, [string]$Name, [string]$Detail = '') { Add-Result $Phase $Name 'NOT TESTED' $Detail }

function Invoke-Phase([string]$Name, [scriptblock]$Body) {
  Write-Host ''
  Write-Host "=== $Name ==="
  try { & $Body }
  catch {
    Add-Result $Name 'the phase ran to its end' 'FAIL' ('{0} (line {1})' -f $_.Exception.Message, $_.InvocationInfo.ScriptLineNumber)
    Save-DesktopShot ('error-' + ($Name -replace '[^A-Za-z0-9]+', '-'))
  }
}

function Wait-Until([scriptblock]$Test, [int]$Seconds, [int]$EveryMs = 500) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try { if (& $Test) { return $true } } catch { }
    Start-Sleep -Milliseconds $EveryMs
  }
  return $false
}

# ---------------------------------------------------------------------------------------------
# Windows: screenshots, windows, buttons
# ---------------------------------------------------------------------------------------------

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AbmNative {
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
}
'@
$WM_COMMAND = 0x0111
$BM_CLICK = 0x00F5
$TDM_CLICK_BUTTON = 0x0466
$ButtonIds = @{ OK = 1; Yes = 6; No = 7 }
$Shots = 0

function Save-DesktopShot([string]$Name) {
  try {
    $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
    $script:Shots += 1
    $bmp.Save((Join-Path $Evidence ('desktop-{0:D2}-{1}.png' -f $script:Shots, $Name)), [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose()
    $bmp.Dispose()
  } catch {
    Write-Host "  (no desktop screenshot '$Name': $($_.Exception.Message))"
  }
}

function Get-TopWindows {
  $list = New-Object System.Collections.ArrayList
  try {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($w in $all) {
      try {
        [void]$list.Add([pscustomobject]@{
            el = $w; name = [string]$w.Current.Name; cls = [string]$w.Current.ClassName
            procId = [int]$w.Current.ProcessId; hwnd = [int]$w.Current.NativeWindowHandle
          })
      } catch { }
    }
  } catch { }
  return , $list
}

# Every control in a window: its kind, its text without the "&" of a shortcut key, and whether it can be used.
function Get-Controls($Window) {
  $list = New-Object System.Collections.ArrayList
  try {
    $all = $Window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($c in $all) {
      try {
        [void]$list.Add([pscustomobject]@{
            el = $c; kind = ([string]$c.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '')
            name = ([string]$c.Current.Name -replace '&', ''); enabled = [bool]$c.Current.IsEnabled
            hwnd = [int]$c.Current.NativeWindowHandle
          })
      } catch { }
    }
  } catch { }
  return , $list
}

function Get-WindowText($Window) {
  $texts = @((Get-Controls $Window) | Where-Object { $_.kind -eq 'Text' -and $_.name } | ForEach-Object { $_.name })
  return (($texts -join ' ') -replace '\s+', ' ').Trim()
}

function Write-WindowList([string]$Why) {
  Write-Host "  Windows on the desktop ($Why):"
  foreach ($w in (Get-TopWindows)) {
    if ($w.name -or $w.cls -match '^(#32770|TWizardForm|TUninstallProgressForm)$') { Write-Host ('    [{0}] "{1}" (process {2})' -f $w.cls, $w.name, $w.procId) }
  }
}

function Push-Button($Control, [int]$TopWindow) {
  if ($TopWindow) { [void][AbmNative]::SetForegroundWindow([IntPtr]$TopWindow) }
  if ($Control.hwnd -ne 0) {
    [void][AbmNative]::PostMessage([IntPtr]$Control.hwnd, $BM_CLICK, [IntPtr]::Zero, [IntPtr]::Zero)
    return
  }
  $pattern = $Control.el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
  $pattern.Invoke()
}

# Answers a message box whose text matches, as a click on the named button would. Returns the box's text, or $null.
function Answer-MessageBox([string]$Label, [string]$TextRegex, [string]$Button, [int]$TimeoutSec = 120) {
  $found = $null
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while (-not $found -and (Get-Date) -lt $deadline) {
    foreach ($w in (Get-TopWindows)) {
      if ($w.cls -ne '#32770') { continue }
      $text = Get-WindowText $w.el
      if ($text -match $TextRegex) { $found = [pscustomobject]@{ hwnd = $w.hwnd; el = $w.el; title = $w.name; text = $text }; break }
    }
    if (-not $found) { Start-Sleep -Milliseconds 400 }
  }
  if (-not $found) {
    Save-DesktopShot "no-box-$Label"
    Write-WindowList "waiting for the '$Label' message box"
    return $null
  }
  Save-DesktopShot "box-$Label"
  Write-Host ('  Message box "{0}": {1}  -> {2}' -f $found.title, $found.text, $Button)
  $handle = [IntPtr]$found.hwnd
  $gone = { -not [AbmNative]::IsWindow($handle) }
  [void][AbmNative]::PostMessage($handle, $WM_COMMAND, [IntPtr]$ButtonIds[$Button], [IntPtr]::Zero)
  if (-not (Wait-Until $gone 5 200)) {
    [void][AbmNative]::PostMessage($handle, $TDM_CLICK_BUTTON, [IntPtr]$ButtonIds[$Button], [IntPtr]::Zero)
    if (-not (Wait-Until $gone 5 200)) {
      $b = @((Get-Controls $found.el) | Where-Object { $_.kind -eq 'Button' -and $_.name -eq $Button }) | Select-Object -First 1
      if ($b) { Push-Button $b $found.hwnd }
      if (-not (Wait-Until $gone 5 200)) { Write-Host "  The '$Label' message box did not close." }
    }
  }
  return $found.text
}

# Clicks through Setup's pages as a person would: accept the license, Next, Install, Finish.
function Invoke-SetupWizard([string[]]$SetupArgs, [int]$TimeoutSec = 300) {
  $r = [pscustomobject]@{ completed = $false; pages = (New-Object System.Collections.ArrayList); exitCode = $null; problem = '' }
  $p = Start-Process -FilePath $Installer -ArgumentList $SetupArgs -PassThru
  $null = $p.Handle
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  $seen = $false
  $lastPage = ''
  $acceptClicks = 0
  $finishClicked = $false
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 800
    $wizard = $null
    foreach ($w in (Get-TopWindows)) {
      if ($w.cls -eq 'TWizardForm') { $wizard = $w }
      # A message box from Setup (an error, a question) would stop a person too: record it and answer OK.
      if ($w.cls -eq '#32770' -and $w.name -match 'Setup') {
        $text = Get-WindowText $w.el
        $r.problem = "Setup showed a message box: $text"
        Save-DesktopShot 'setup-message-box'
        [void][AbmNative]::PostMessage([IntPtr]$w.hwnd, $WM_COMMAND, [IntPtr]1, [IntPtr]::Zero)
      }
    }
    if (-not $wizard) {
      if ($p.HasExited) { break }
      continue
    }
    $seen = $true
    $controls = Get-Controls $wizard.el
    # A page is told apart by its heading and first line (the first two texts that are not buttons).
    $page = (@($controls | Where-Object { $_.name -and $_.kind -notmatch '^(Button|RadioButton|CheckBox|TitleBar|MenuBar|MenuItem|ScrollBar|Thumb|Image)$' }) | Select-Object -First 2 | ForEach-Object { $_.name.Substring(0, [Math]::Min(70, $_.name.Length)) }) -join ' / '
    if ($page -and $page -ne $lastPage) {
      $lastPage = $page
      [void]$r.pages.Add($page)
      Save-DesktopShot ('setup-page-{0}' -f $r.pages.Count)
      Write-Host "  Setup page: $page"
      Write-Host ('    controls: ' + ((@($controls | Where-Object { $_.name -and $_.kind -match '^(Button|RadioButton|CheckBox|ListItem)$' }) | ForEach-Object { "$($_.kind) '$($_.name)'$(if (-not $_.enabled) { ' (off)' })" }) -join ', '))
    }
    # The same button is labelled Next, Install and Finish in turn ("Next >" in older Inno Setup versions).
    $button = { param($pattern) @($controls | Where-Object { $_.kind -eq 'Button' -and $_.enabled -and $_.name -match $pattern }) | Select-Object -First 1 }
    $finish = & $button '^Finish$'
    if ($finish) { Push-Button $finish $wizard.hwnd; $finishClicked = $true; Start-Sleep -Seconds 1; continue }
    $accept = @($controls | Where-Object { $_.kind -eq 'RadioButton' -and $_.name -eq 'I accept the agreement' }) | Select-Object -First 1
    if ($accept -and $acceptClicks -lt 2) {
      $selected = $false
      try { $selected = [bool]$accept.el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch { }
      if (-not $selected) { Push-Button $accept $wizard.hwnd; $acceptClicks += 1; continue }
    }
    $install = & $button '^Install$'
    if ($install) { Push-Button $install $wizard.hwnd; continue }
    $next = & $button '^Next( >)?$'
    if ($next) { Push-Button $next $wizard.hwnd; continue }
  }
  if (-not $p.HasExited) { [void]$p.WaitForExit(20000) }
  if ($p.HasExited) { $r.exitCode = $p.ExitCode }
  $r.completed = $seen -and $finishClicked -and $p.HasExited -and ($p.ExitCode -eq 0)
  if (-not $r.completed -and -not $r.problem) {
    if (-not $seen) { $r.problem = 'Setup''s window never appeared.' }
    elseif (-not $finishClicked) { $r.problem = "Setup stopped at the page '$lastPage'." }
    else { $r.problem = "Setup ended with exit code $($r.exitCode)." }
    Save-DesktopShot 'setup-stuck'
    Write-WindowList 'Setup did not finish'
  }
  if (-not $p.HasExited) {
    Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -like 'AIBucketMonitor-Setup-*' } | Stop-Process -Force -ErrorAction SilentlyContinue
  }
  return $r
}

# ---------------------------------------------------------------------------------------------
# The app
# ---------------------------------------------------------------------------------------------

function Get-Health {
  try { return Invoke-RestMethod -Uri "$Url/api/health" -TimeoutSec 5 } catch { return $null }
}
function Wait-Health([int]$Seconds = 120) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    $h = Get-Health
    if ($h -and $h.ok -and $h.app -eq 'ai-bucket-monitor') { return $h }
    Start-Sleep -Milliseconds 500
  }
  return $null
}
# Every process running from the program folder. Callers wrap this in @() to count or index it.
function Get-AppProcesses {
  Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($AppDir, [System.StringComparison]::OrdinalIgnoreCase) }
}
# The app's long-running processes, the tray program and the server (node.exe running server\index.ts),
# as "name id" sorted by id. Callers wrap this in @() too. Right after a start, the launcher also runs
# the bundled node.exe for a moment (its Node.js and packaged-app checks), so a check that compares the
# app's processes before and after a step uses these, not every process from the program folder.
function Get-AppCoreProcesses {
  Get-AppProcesses | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' -or ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'server[\\/]index\.ts') } |
    Sort-Object ProcessId | ForEach-Object { "$($_.Name) $($_.ProcessId)" }
}
function Get-Listeners { Get-NetTCPConnection -LocalPort 4829 -State Listen -ErrorAction SilentlyContinue }
function Write-AppProcesses([string]$When) {
  Write-Host "  The app's processes ($When):"
  foreach ($p in @(Get-AppProcesses)) {
    $line = [string]$p.CommandLine
    if ($line.Length -gt 150) { $line = $line.Substring(0, 150) + '...' }
    Write-Host ('    {0} id {1} parent {2}: {3}' -f $p.Name, $p.ProcessId, $p.ParentProcessId, $line)
  }
}
function Get-RunValue { return (Get-ItemProperty -Path $RunKey -ErrorAction SilentlyContinue).AIBucketMonitor }
function Close-Browsers { Get-Process msedge, chrome, firefox, iexplore -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue }
function Start-FromStartMenu { Start-Process -FilePath (Join-Path $StartMenu 'AI Bucket Monitor.lnk') }

function Invoke-TrayExit {
  $p = Start-Process -FilePath $TrayExe -ArgumentList '--exit' -PassThru
  $null = $p.Handle
  if (-not $p.WaitForExit(90000)) { return -1 }
  return $p.ExitCode
}

function Save-AppLogs([string]$Tag) {
  $logs = Join-Path $DataDir 'logs'
  if (-not (Test-Path $logs)) { return }
  $dest = Join-Path $Evidence "app-logs-$Tag"
  New-Item -ItemType Directory -Force $dest | Out-Null
  Copy-Item (Join-Path $logs '*') $dest -Force -ErrorAction SilentlyContinue
}

function Invoke-SilentSetup([string]$Tag, [string[]]$Extra = @(), [string]$File = '') {
  $log = Join-Path $Evidence "setup-$Tag.log"
  $setupArgs = @('/CURRENTUSER', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$log`"") + $Extra
  if (-not $File) { $File = $Installer }
  $p = Start-Process -FilePath $File -ArgumentList $setupArgs -PassThru
  $null = $p.Handle
  if (-not $p.WaitForExit(300000)) { try { $p.Kill() } catch { }; return -1 }
  return $p.ExitCode
}

function Get-Uninstaller { return ([string](Get-ItemProperty -Path $UninstKey -ErrorAction Stop).UninstallString).Trim('"') }
function Wait-UninstallerGone([int]$Seconds = 180) {
  return Wait-Until { -not (Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -like '_iu*' -or $_.Name -like 'unins0*' }) } $Seconds
}
function Invoke-SilentUninstall([string]$Tag, [string[]]$Extra = @()) {
  $log = Join-Path $Evidence "uninstall-$Tag.log"
  $p = Start-Process -FilePath (Get-Uninstaller) -ArgumentList (@('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$log`"") + $Extra) -PassThru
  $null = $p.Handle
  [void]$p.WaitForExit(180000)
  [void](Wait-UninstallerGone 180)
  return $p.ExitCode
}

# What an uninstall left behind. The program folder can take half a minute to go when something was still using it.
function Get-Leftovers([bool]$DataStays) {
  [void](Wait-Until { -not (Test-Path $AppDir) } 60 1000)
  $left = New-Object System.Collections.ArrayList
  if (Test-Path $UninstKey) { [void]$left.Add('the entry in Settings > Apps') }
  if (Test-Path $AppDir) { [void]$left.Add('the program folder (' + ((Get-ChildItem $AppDir -Force -ErrorAction SilentlyContinue | Select-Object -First 8 | ForEach-Object { $_.Name }) -join ', ') + ')') }
  $procs = @(Get-AppProcesses | ForEach-Object { "$($_.Name) ($($_.ProcessId))" }) + @(Get-Process AIBucketMonitor -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Name) ($($_.Id))" })
  if ($procs.Count -gt 0) { [void]$left.Add('running: ' + (($procs | Sort-Object -Unique) -join ', ')) }
  if (@(Get-Listeners).Count -gt 0) { [void]$left.Add('a listener on port 4829') }
  if (Get-RunValue) { [void]$left.Add('the Start with Windows entry') }
  if (Test-Path $StartMenu) { [void]$left.Add('the Start menu folder') }
  if (Test-Path $DesktopIcon) { [void]$left.Add('the desktop shortcut') }
  if ($DataStays) {
    if (-not (Test-Path (Join-Path $DataDir 'monitor.db'))) { [void]$left.Add('MISSING: the data folder should have been kept') }
  } elseif (Test-Path $DataDir) {
    [void]$left.Add('the data folder (' + ((Get-ChildItem $DataDir -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) -join ', ') + ')')
  }
  return , $left
}

# Runs the browser helper and returns its one line of JSON as an object ({ ok = $false; error } when it failed).
$HelperRuns = 0
function Invoke-Helper([string]$Command, [string]$Label, [string]$Argument = '', [int]$TimeoutSec = 300) {
  $script:HelperRuns += 1
  $out = Join-Path $Evidence ('helper-{0:D2}-{1}.out.txt' -f $script:HelperRuns, $Label)
  $err = Join-Path $Evidence ('helper-{0:D2}-{1}.err.txt' -f $script:HelperRuns, $Label)
  $helperArgs = @("`"$Helper`"", "`"$Evidence`"", $Command, $Label)
  if ($Argument) { $helperArgs += "`"$Argument`"" }
  $p = Start-Process -FilePath $HelperNode -ArgumentList $helperArgs -WorkingDirectory $RepoRoot -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
  $null = $p.Handle
  if (-not $p.WaitForExit($TimeoutSec * 1000)) {
    try { $p.Kill() } catch { }
    return [pscustomobject]@{ ok = $false; error = "The browser step '$Label' did not finish in $TimeoutSec s." }
  }
  # The helper writes UTF-8; Windows PowerShell would otherwise read it in the ANSI code page.
  $last = @(Get-Content $out -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_.Trim() }) | Select-Object -Last 1
  if (-not $last) { return [pscustomobject]@{ ok = $false; error = ((Get-Content $err -Raw -ErrorAction SilentlyContinue) -split "`n" | Select-Object -First 3) -join ' ' } }
  try { return ($last | ConvertFrom-Json) } catch { return [pscustomobject]@{ ok = $false; error = "Unreadable answer: $last" } }
}
function Get-Provider([string]$Label, [string]$Id) {
  $file = Join-Path $Evidence "state-$Label.json"
  if (-not (Test-Path $file)) { return $null }
  $s = Get-Content $file -Raw -Encoding UTF8 | ConvertFrom-Json
  return @($s.dashboard.json.providers | Where-Object { $_.provider -eq $Id }) | Select-Object -First 1
}

# ---------------------------------------------------------------------------------------------
# 0. The machine
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Machine' {
  $os = Get-CimInstance Win32_OperatingSystem
  Info 'Machine' 'Windows' "$($os.Caption), version $($os.Version)"
  Info 'Machine' 'Windows PowerShell' "$($PSVersionTable.PSVersion)"
  $screen = 'none'
  try { $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $screen = "$($b.Width)x$($b.Height)" } catch { }
  Info 'Machine' 'Session' "user interactive: $([Environment]::UserInteractive); session $((Get-Process -Id $PID).SessionId); screen $screen"
  foreach ($tool in 'node', 'git', 'pwsh', 'claude', 'codex', 'agy', 'grok', 'tailscale') {
    $c = Get-Command $tool -ErrorAction SilentlyContinue
    Info 'Machine' "$tool on PATH" $(if ($c) { $c.Source } else { 'no' })
  }
  try { $mp = Get-MpComputerStatus; Info 'Machine' 'Microsoft Defender' "antivirus on: $($mp.AntivirusEnabled); real-time protection: $($mp.RealTimeProtectionEnabled)" } catch { Info 'Machine' 'Microsoft Defender' 'state not readable' }
  Check 'Machine' 'Node.js is not on the PATH the app is started with' (-not (Get-Command node -ErrorAction SilentlyContinue))
  $State.claudeWasThere = [bool]((Get-Command claude -ErrorAction SilentlyContinue) -or (Test-Path $ClaudeExe))
  Check 'Machine' 'The app has never been on this machine' (-not (Test-Path $AppDir) -and -not (Test-Path $DataDir) -and -not (Test-Path $UninstKey) -and (@(Get-Listeners).Count -eq 0))
  Info 'Machine' 'Claude Code before the test' $(if ($State.claudeWasThere) { 'already installed' } else { 'not installed' })
  Info 'Machine' 'Claude Code settings folder before the test' $(if (Test-Path $ClaudeDir) { 'exists' } else { 'does not exist' })
  Save-DesktopShot 'start'
}

# ---------------------------------------------------------------------------------------------
# 1. The installer file
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Installer file' {
  $file = Get-Item $Installer
  Info 'Installer file' 'Name and size' "$($file.Name), $($file.Length) bytes"
  $hash = (Get-FileHash $Installer -Algorithm SHA256).Hash.ToLower()
  if ($ExpectedSha256) { Check 'Installer file' 'SHA-256 is the released one' ($hash -eq $ExpectedSha256.ToLower()) $hash }
  else { Info 'Installer file' 'SHA-256 (built from this commit, so there is nothing to compare it with)' $hash }
  # Inno Setup pads these fields with spaces.
  $productVersion = ([string]$file.VersionInfo.ProductVersion).Trim()
  Check 'Installer file' 'Version in the file' ($productVersion -eq $ExpectedVersion) "product version $productVersion, company $(([string]$file.VersionInfo.CompanyName).Trim())"
  Info 'Installer file' 'Code signature' "$((Get-AuthenticodeSignature $Installer).Status)"
}
if (@($Results | Where-Object { $_.status -eq 'FAIL' }).Count -gt 0) {
  Write-Host 'Stopping: this is not a clean machine or not the released installer.'
  $Results | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Evidence 'results.json') -Encoding UTF8
  exit 1
}

# ---------------------------------------------------------------------------------------------
# 2. Install through Setup's pages, with "Start with Windows" ticked, and let Finish start the app
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Install with the wizard' {
  $log = Join-Path $Evidence 'setup-wizard.log'
  $w = Invoke-SetupWizard @('/TASKS="desktopicon,startwithwindows"', "/LOG=`"$log`"")
  Check 'Install with the wizard' 'Setup ran from the first page to Finish' $w.completed $(if ($w.completed) { "$($w.pages.Count) pages: " + ($w.pages -join ' | ') } else { $w.problem })
  $State.wizard = $w.completed
  if (-not $w.completed) {
    # Go on with a silent install, so the rest of the test still says something.
    if (Test-Path $UninstKey) { [void](Invoke-SilentUninstall 'after-failed-wizard' @('/DELETEDATA=1')) }
    $code = Invoke-SilentSetup 'instead-of-wizard' @('/TASKS="desktopicon,startwithwindows"')
    Info 'Install with the wizard' 'Silent install instead' "exit code $code"
    Start-FromStartMenu
  }
  $h = Wait-Health 150
  if ($w.completed) { Check 'Install with the wizard' 'Finish started the app' ([bool]$h) $(if ($h) { 'the server answered' } else { 'no answer on 127.0.0.1:4829 after 150 s' }) }
  if (-not $h) { Start-FromStartMenu; $h = Wait-Health 150 }
  $State.running = [bool]$h
  Start-Sleep -Seconds 8
  Save-DesktopShot 'after-install'
}

# ---------------------------------------------------------------------------------------------
# 3. What the install left on the machine
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Installed state' {
  $u = Get-ItemProperty -Path $UninstKey -ErrorAction SilentlyContinue
  Check 'Installed state' 'Entry in Settings > Apps' ($u -and $u.DisplayName -eq 'AI Bucket Monitor' -and $u.DisplayVersion -eq $ExpectedVersion -and $u.Publisher -eq 'AJACE Holdings LLC') $(if ($u) { "$($u.DisplayName) $($u.DisplayVersion), $($u.Publisher)" } else { 'missing' })
  Check 'Installed state' 'The uninstaller it names exists' ($u -and (Test-Path (Get-Uninstaller)))
  $need = 'AIBucketMonitor.exe', 'node\node.exe', 'server\index.ts', 'dist\index.html', 'bridge', 'claude-plugin', 'scripts\Start-AIBucketMonitor.ps1', 'LICENSE', 'node-LICENSE.txt', 'package.json'
  $missing = @($need | Where-Object { -not (Test-Path (Join-Path $AppDir $_)) })
  Check 'Installed state' 'Program files' ($missing.Count -eq 0) $(if ($missing.Count) { 'missing: ' + ($missing -join ', ') } else { (Get-ChildItem $AppDir | ForEach-Object { $_.Name }) -join ', ' })
  $notices = @(Get-ChildItem $AppDir -Filter '*NOTICE*' -ErrorAction SilentlyContinue)
  Check 'Installed state' 'Third-party notices are installed' ($notices.Count -gt 0) (($notices | ForEach-Object { "$($_.Name) ($($_.Length) bytes)" }) -join ', ')
  $nodeExe = Join-Path $AppDir 'node\node.exe'
  $sig = Get-AuthenticodeSignature $nodeExe
  Check 'Installed state' 'Bundled Node.js is signed by its publisher' ($sig.Status -eq 'Valid' -and $sig.SignerCertificate.Subject -match 'OpenJS Foundation') "$(& $nodeExe --version), $($sig.Status), $($sig.SignerCertificate.Subject -replace ',.*', '')"
  $links = 'AI Bucket Monitor', 'Stop AI Bucket Monitor', 'Reset admin password', 'Uninstall AI Bucket Monitor'
  $shell = New-Object -ComObject WScript.Shell
  $bad = @($links | Where-Object { $l = Join-Path $StartMenu "$_.lnk"; -not (Test-Path $l) -or -not (Test-Path $shell.CreateShortcut($l).TargetPath) })
  Check 'Installed state' 'Start menu shortcuts point at files that exist' ($bad.Count -eq 0) $(if ($bad.Count) { 'wrong: ' + ($bad -join ', ') } else { $links -join ', ' })
  Check 'Installed state' 'Desktop shortcut' ((Test-Path $DesktopIcon) -and (Test-Path $shell.CreateShortcut($DesktopIcon).TargetPath))
  Check 'Installed state' 'Start with Windows entry (it was ticked)' ((Get-RunValue) -eq "`"$TrayExe`" --no-browser") "$(Get-RunValue)"

  Write-AppProcesses 'after the install'
  $procs = @(Get-AppProcesses)
  $tray = @($procs | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' })
  $node = @($procs | Where-Object { $_.Name -eq 'node.exe' })
  Check 'Installed state' 'Tray program is running' ($tray.Count -eq 1) "$($tray.Count) copy"
  Check 'Installed state' 'The server runs on the bundled Node.js' ($node.Count -ge 1 -and @($node | Where-Object { $_.ExecutablePath -ne $nodeExe }).Count -eq 0) (($node | ForEach-Object { $_.ExecutablePath }) -join '; ')
  $State.trayId = if ($tray.Count) { $tray[0].ProcessId } else { 0 }
  $listen = @(Get-Listeners)
  Check 'Installed state' 'Listens on this PC only (127.0.0.1)' ($listen.Count -ge 1 -and @($listen | Where-Object { $_.LocalAddress -ne '127.0.0.1' }).Count -eq 0) (($listen | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort)" }) -join ', ')
  $h = Get-Health
  Check 'Installed state' 'First start asks for setup' ($h -and $h.setupRequired -eq $true)

  $codeFile = Join-Path $DataDir 'setup-code.txt'
  Check 'Installed state' 'Setup code file exists' (Test-Path $codeFile)
  if (Test-Path $codeFile) {
    $State.setupCode = (Get-Content $codeFile -Raw).Trim()
    $inLogs = @(Get-ChildItem (Join-Path $DataDir 'logs') -File -ErrorAction SilentlyContinue | Select-String -SimpleMatch $State.setupCode -List | ForEach-Object { Split-Path $_.Path -Leaf })
    Check 'Installed state' 'The setup code is not written to the logs' ($inLogs.Count -eq 0) $(if ($inLogs.Count) { 'found in: ' + ($inLogs -join ', ') } else { '' })
  }
  $acl = Get-Acl $DataDir
  $who = @($acl.Access | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
  $me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  $others = @($who | Where-Object { $_ -ne $me -and $_ -ne 'NT AUTHORITY\SYSTEM' -and $_ -ne 'BUILTIN\Administrators' })
  Check 'Installed state' 'Data folder is private to this account' ($acl.AreAccessRulesProtected -and $others.Count -eq 0) ("inherits: $(-not $acl.AreAccessRulesProtected); access: " + ($who -join ', '))
  $errLog = Join-Path $DataDir 'logs\server.err.log'
  $errText = if (Test-Path $errLog) { (Get-Content $errLog -Raw) } else { '' }
  Info 'Installed state' 'Server error log' $(if ($errText -and $errText.Trim()) { ($errText.Trim() -split "`n" | Select-Object -First 3) -join ' / ' } else { 'empty' })
  Save-AppLogs 'after-install'
}

# ---------------------------------------------------------------------------------------------
# 4. First run in a browser, and what a PC with no AI tools shows
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'First run' {
  Close-Browsers
  if (-not $State.setupCode) { Skip 'First run' 'Setup in the browser' 'no setup code'; return }
  $r = Invoke-Helper 'setup' 'first-run' $State.setupCode
  Check 'First run' 'Created the password from the setup link and reached the dashboard' ($r.ok -and $r.authenticated -eq $true) $(if ($r.ok) { '' } else { $r.error })
  if (-not $r.ok) { return }
  $State.setUp = $true
  Check 'First run' 'The link fills in the setup code and leaves the address bar' ($r.codeFieldShown -eq $false -and $r.codeLeftInAddress -eq $false) "code field shown: $($r.codeFieldShown); code still in the address: $($r.codeLeftInAddress)"
  Check 'First run' 'setup-code.txt is removed after setup' (-not (Test-Path (Join-Path $DataDir 'setup-code.txt')))
  Check 'First run' 'Version shown by the app' ($r.updateCheck.json.currentVersion -eq $ExpectedVersion) "$($r.updateCheck.json.currentVersion)"
  Info 'First run' 'Check for updates' $(if ($r.updateCheck.json.error) { "$($r.updateCheck.json.error)" } else { "latest: $($r.updateCheck.json.latestVersion); up to date: $($r.updateCheck.json.upToDate)" })
  Check 'First run' 'Gemini and Grok are off on a new install' ($r.connection.gemini -eq 'disabled' -and $r.connection.grok -eq 'disabled' -and $r.monitoring.gemini -eq $false -and $r.monitoring.grok -eq $false) "gemini: $($r.connection.gemini); grok: $($r.connection.grok)"
  Check 'First run' 'Claude and OpenAI monitoring are on' ($r.monitoring.claude -eq $true -and $r.monitoring.openai -eq $true)
  if ($State.claudeWasThere) { Info 'First run' 'Claude card' "$($r.connection.claude) (Claude Code was already on this machine)" }
  else {
    $c = Get-Provider 'first-run' 'claude'
    Check 'First run' 'Claude card says Claude Code is not installed' ($r.connection.claude -eq 'not_installed') "$($r.connection.claude): $($c.connectionDetail)"
  }
  $o = Get-Provider 'first-run' 'openai'
  Check 'First run' 'OpenAI card says Codex is not installed' ($r.connection.openai -eq 'not_installed') "$($r.connection.openai): $($o.connectionDetail)"
  if (-not $State.claudeWasThere) {
    # Settings > Providers offers Connect even then. It must say why not, and leave nothing behind.
    $c = Invoke-Helper 'post' 'connect-without-claude' '/api/providers/claude/connect'
    $wrote = Test-Path (Join-Path $ClaudeDir 'settings.json')
    Check 'First run' 'Connect without Claude Code says so and writes nothing' ($c.ok -and $c.response.status -eq 400 -and -not $wrote) "HTTP $($c.response.status): $($c.response.error); wrote Claude Code's settings.json: $wrote"
  }
}

# ---------------------------------------------------------------------------------------------
# 5. Claude Code installed while the app runs: found without a restart, signed out, sign-in window
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Claude Code' {
  if (-not $State.setUp) { Skip 'Claude Code' 'All Claude Code steps' 'the dashboard was not set up'; return }
  if (-not (Test-Path $ClaudeExe)) {
    $out = Join-Path $Evidence 'claude-install.out.txt'
    $p = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', '"irm https://claude.ai/install.ps1 | iex"' -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError (Join-Path $Evidence 'claude-install.err.txt')
    $null = $p.Handle
    if (-not $p.WaitForExit(600000)) { try { $p.Kill() } catch { } }
  }
  if (-not (Test-Path $ClaudeExe)) { Skip 'Claude Code' 'All Claude Code steps' "Claude Code's installer did not leave $ClaudeExe"; return }
  Info 'Claude Code' 'Installed, not signed in' "$(& $ClaudeExe --version)"
  Info 'Claude Code' 'claude on the PATH the app was started with' $(if (Get-Command claude -ErrorAction SilentlyContinue) { 'yes' } else { 'no: the app has to find it in its install folder' })

  # Refresh must find it at once. A first answer from a fresh Claude Code can take a moment.
  $r = $null
  foreach ($try in 1..4) {
    $r = Invoke-Helper 'refresh' "claude-found-$try" 'claude'
    if (-not $r.ok -or $r.connection.claude -ne 'checking') { break }
    Start-Sleep -Seconds 20
  }
  $label = "claude-found-$try"
  $c = Get-Provider $label 'claude'
  Check 'Claude Code' 'Refresh finds Claude Code without a restart' ($r.ok -and $r.connection.claude -ne 'not_installed') "$($r.connection.claude): $($c.connectionDetail)"
  Check 'Claude Code' 'The card says it is signed out' ($r.ok -and $r.connection.claude -eq 'signed_out') "$($r.connection.claude) (Refresh pressed with: $($r.pressed))"
  $src = Get-Content (Join-Path $Evidence "state-$label.json") -Raw -Encoding UTF8 | ConvertFrom-Json
  $where = @($src.sources.json.providers | Where-Object { $_.provider -eq 'claude' }).lines | Where-Object { $_.label -eq 'Claude Code' }
  Info 'Claude Code' 'Where the app found it' "$($where.value)"

  if ($r.ok -and $r.connection.claude -eq 'signed_out') {
    $s = Invoke-Helper 'signin' 'claude-sign-in' 'claude'
    Check 'Claude Code' 'The card offers Sign in with Claude' ($s.ok -and $s.buttonLabel -eq 'Sign in with Claude') "button: $($s.buttonLabel)"
    $login = { Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'claude.exe' -and $_.CommandLine -match 'auth\s+login' } }
    $opened = Wait-Until { @(& $login).Count -gt 0 } 45
    Start-Sleep -Seconds 6
    Save-DesktopShot 'sign-in-window'
    $shells = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'powershell.exe' -and $_.CommandLine -match '-NoExit' -and $_.CommandLine -match '-EncodedCommand' })
    $running = @(& $login)
    Check 'Claude Code' 'Sign in opens a window running "claude auth login"' $opened "claude auth login running: $($running.Count) ($(($running | ForEach-Object { $_.ExecutablePath }) -join ', ')); sign-in windows: $($shells.Count)"
    Check 'Claude Code' 'The sign-in command is still running after 6 s (no immediate error)' ($running.Count -gt 0)
    $browsers = @(Get-Process msedge, chrome, firefox -ErrorAction SilentlyContinue)
    Check 'Claude Code' 'The sign-in command opened a browser' ($browsers.Count -gt 0) (($browsers | ForEach-Object { $_.Name } | Sort-Object -Unique) -join ', ')
    foreach ($proc in $running + $shells) { Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue }
    Close-Browsers
  } else {
    Skip 'Claude Code' 'Sign-in window' 'the card did not reach the signed-out state'
  }
  $State.claudeReady = $true
}

# ---------------------------------------------------------------------------------------------
# 5b. A tool in a folder whose name has letters outside ASCII, as under C:\Users\<a person's name>
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'A folder name outside ASCII' {
  if (-not $State.claudeReady) { Skip 'A folder name outside ASCII' 'All steps' 'Claude Code is not installed'; return }
  # The same program, reached through <home>\<Jose Muller, written with its accents>\.local\bin (a link
  # to the folder it is in). This file stays plain ASCII, so the name is put together from character codes.
  $person = 'Jos' + [char]0xE9 + ' M' + [char]0xFC + 'ller'
  $folder = Join-Path $env:USERPROFILE "$person\.local\bin"
  New-Item -ItemType Directory -Force (Split-Path $folder) | Out-Null
  New-Item -ItemType Junction -Path $folder -Target (Split-Path $ClaudeExe) | Out-Null
  # The app sees PATH as it was when it started: stop it, and start it with that folder on PATH.
  [void](Invoke-TrayExit)
  [void](Wait-Until { @(Get-AppProcesses).Count -eq 0 } 30)
  $savedPath = $env:PATH
  $env:PATH = "$folder;$savedPath"
  try {
    Start-FromStartMenu
    [void](Wait-Health 150)
    Close-Browsers
    $r = $null
    foreach ($try in 1..4) {
      $r = Invoke-Helper 'refresh' "other-letters-$try" 'claude'
      if (-not $r.ok -or $r.connection.claude -ne 'checking') { break }
      Start-Sleep -Seconds 20
    }
    $c = Get-Provider "other-letters-$try" 'claude'
    $src = Get-Content (Join-Path $Evidence "state-other-letters-$try.json") -Raw -Encoding UTF8 | ConvertFrom-Json
    $where = @($src.sources.json.providers | Where-Object { $_.provider -eq 'claude' }).lines | Where-Object { $_.label -eq 'Claude Code' }
    $expected = Join-Path $folder 'claude.exe'
    Check 'A folder name outside ASCII' "Claude Code on PATH in a folder named $person is found and can be started" ($r.ok -and $r.connection.claude -eq 'signed_out' -and $where.value -eq $expected) "$($r.connection.claude): $($c.connectionDetail) Found at: $($where.value)"
  } finally {
    $env:PATH = $savedPath
    [void](Invoke-TrayExit)
    [void](Wait-Until { @(Get-AppProcesses).Count -eq 0 } 30)
    # The link only, never what it points at.
    try { [System.IO.Directory]::Delete($folder, $false) } catch { }
    if (-not (Test-Path $folder)) { Remove-Item (Join-Path $env:USERPROFILE $person) -Recurse -Force -ErrorAction SilentlyContinue }
    Start-FromStartMenu
    [void](Wait-Health 150)
    Close-Browsers
  }
  Check 'A folder name outside ASCII' 'Claude Code itself is untouched afterwards' (Test-Path $ClaudeExe)
}

# ---------------------------------------------------------------------------------------------
# 5c. Connect and Disconnect, as far as they go without an account: what they leave in Claude Code's settings
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Connect and Disconnect' {
  if (-not $State.claudeReady) { Skip 'Connect and Disconnect' 'All steps' 'Claude Code is not installed'; return }
  $ours = 'ai-bucket-monitor|AIBucketMonitor|AI Bucket Monitor'
  $settings = Join-Path $ClaudeDir 'settings.json'
  $before = if (Test-Path $settings) { Get-Content $settings -Raw -Encoding UTF8 } else { $null }
  $connect = Invoke-Helper 'post' 'claude-connect' '/api/providers/claude/connect'
  Check 'Connect and Disconnect' 'Connect answers, signed out or not' ($connect.ok -and $connect.response.ok -eq $true) "HTTP $($connect.response.status): $($connect.response.message)$($connect.response.error)"
  $after = $null
  if (Test-Path $settings) {
    Copy-Item $settings (Join-Path $Evidence 'claude-settings-after-connect.json') -Force
    $after = Get-Content $settings -Raw -Encoding UTF8 | ConvertFrom-Json
  }
  $plugin = [bool]($after -and $after.enabledPlugins -and $after.enabledPlugins.'ai-bucket-monitor-usage@ai-bucket-monitor' -eq $true)
  Check 'Connect and Disconnect' 'Connect turns the plugin on in Claude Code' $plugin
  # The app was started with no Node.js on its PATH (this script took it off), and the status line's command is "node ...".
  $line = if ($after -and $after.statusLine) { [string]$after.statusLine.command } else { '' }
  Check 'Connect and Disconnect' 'Connect adds no status line where its command could not start' (-not $line) $line

  $disconnect = Invoke-Helper 'post' 'claude-disconnect' '/api/providers/claude/disconnect'
  Check 'Connect and Disconnect' 'Disconnect answers' ($disconnect.ok -and $disconnect.response.ok -eq $true) "HTTP $($disconnect.response.status): $($disconnect.response.message)$($disconnect.response.error)"
  $traces = New-Object System.Collections.ArrayList
  foreach ($f in $settings, (Join-Path $ClaudeDir 'plugins\known_marketplaces.json'), (Join-Path $ClaudeDir 'plugins\installed_plugins.json')) {
    if ((Test-Path $f) -and @(Select-String -Path $f -Pattern $ours -List).Count -gt 0) { [void]$traces.Add((Split-Path $f -Leaf)) }
  }
  Check 'Connect and Disconnect' 'After Disconnect nothing of the app is left in Claude Code''s settings' ($traces.Count -eq 0) $(if ($traces.Count) { 'still mentioned in: ' + ($traces -join ', ') } else { '' })
  if (Test-Path $settings) {
    Copy-Item $settings (Join-Path $Evidence 'claude-settings-after-disconnect.json') -Force
    $json = Get-Content $settings -Raw -Encoding UTF8 | ConvertFrom-Json
    $empty = @($json.PSObject.Properties | Where-Object { $_.Name -in 'enabledPlugins', 'extraKnownMarketplaces', 'statusLine' -and (-not $_.Value -or @($_.Value.PSObject.Properties).Count -eq 0) } | ForEach-Object { $_.Name })
    Check 'Connect and Disconnect' 'Disconnect leaves no empty keys of its own' ($empty.Count -eq 0) $(if ($empty.Count) { 'empty: ' + ($empty -join ', ') } else { "settings.json keys: $(($json.PSObject.Properties.Name) -join ', ')" })
  } else {
    Info 'Connect and Disconnect' 'Claude Code settings file after Disconnect' $(if ($null -eq $before) { 'none, as before' } else { 'removed' })
  }
  Save-AppLogs 'after-claude'
}

# ---------------------------------------------------------------------------------------------
# 6. Stop, start again, and a server that was ended abruptly
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Stop and start' {
  if (-not $State.running) { Skip 'Stop and start' 'All steps' 'the app was not running'; return }
  $code = Invoke-TrayExit
  Check 'Stop and start' 'Stop ends the tray program and the server (exit code 10)' ($code -eq 10 -and (Wait-Until { @(Get-AppProcesses).Count -eq 0 -and @(Get-Listeners).Count -eq 0 } 30)) "exit code $code; processes left: $(@(Get-AppProcesses).Count)"
  $runtime = @(Get-ChildItem (Join-Path $DataDir 'runtime') -File -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
  Check 'Stop and start' 'The runtime files are gone after a stop' ($runtime.Count -eq 0) ($runtime -join ', ')
  Check 'Stop and start' 'A second stop finds nothing to do (exit code 0)' ((Invoke-TrayExit) -eq 0)

  Start-FromStartMenu
  $h = Wait-Health 150
  Check 'Stop and start' 'Starting from the Start menu brings the server back' ([bool]$h)
  if ($State.setUp) {
    Check 'Stop and start' 'It still knows the password' ($h -and $h.setupRequired -eq $false)
    Close-Browsers
    $r = Invoke-Helper 'login' 'after-restart'
    Check 'Stop and start' 'Signing in with the password works' ($r.ok -and $r.authenticated -eq $true) $(if ($r.ok) { '' } else { $r.error })
  }

  # End the server only (as a crash would), and leave the tray program alone: it should bring the server back.
  Write-AppProcesses 'before the server is ended'
  $server = @(Get-AppProcesses | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'server[\\/]index\.ts' })
  $trayBefore = @(Get-AppProcesses | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' } | ForEach-Object { $_.ProcessId })
  if ($server.Count -eq 1 -and $trayBefore.Count -eq 1) {
    $ended = Get-Date
    Stop-Process -Id $server[0].ProcessId -Force
    [void](Wait-Until { -not (Get-Health) } 10 300)
    $back = Wait-Health 300
    $trayAfter = @(Get-AppProcesses | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' } | ForEach-Object { $_.ProcessId })
    Check 'Stop and start' 'The tray program restarts a server that was ended abruptly' ($back -and ($trayAfter -join ',') -eq ($trayBefore -join ',')) $(if ($back) { "back after $([int]((Get-Date) - $ended).TotalSeconds) s; same tray program: $(($trayAfter -join ',') -eq ($trayBefore -join ','))" } else { 'no answer after 300 s' })
    Write-AppProcesses 'after the wait'
    if (-not $back) { Start-FromStartMenu; [void](Wait-Health 150) }
  } else {
    Skip 'Stop and start' 'Ending the server abruptly' "found $($server.Count) server and $($trayBefore.Count) tray process(es)"
  }
  Close-Browsers
  Save-AppLogs 'after-restart'
}

# ---------------------------------------------------------------------------------------------
# 6b. "Start with Windows" across updates: the tray menu's switch decides, not the last install
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Start with Windows across updates' {
  $on = "`"$TrayExe`" --no-browser"
  if (-not (Get-Health)) { Start-FromStartMenu; [void](Wait-Health 150); Close-Browsers }
  Check 'Start with Windows across updates' 'It is on, as ticked at the install' ((Get-RunValue) -eq $on) "$(Get-RunValue)"

  # Turned off in the tray menu, which removes the entry.
  Remove-ItemProperty -Path $RunKey -Name 'AIBucketMonitor' -ErrorAction SilentlyContinue
  $code = Invoke-SilentSetup 'update-startup-off'
  [void](Wait-Health 150)
  Check 'Start with Windows across updates' 'A silent update leaves it off after it was turned off' ($code -eq 0 -and -not (Get-RunValue)) "exit code $code; entry: $(Get-RunValue)"
  Remove-ItemProperty -Path $RunKey -Name 'AIBucketMonitor' -ErrorAction SilentlyContinue
  $w = Invoke-SetupWizard @("/LOG=`"$(Join-Path $Evidence 'setup-update-wizard-off.log')`"")
  [void](Wait-Health 150)
  Close-Browsers
  Check 'Start with Windows across updates' 'An update through the wizard leaves it off too' ($w.completed -and -not (Get-RunValue)) $(if ($w.completed) { "entry: $(Get-RunValue)" } else { $w.problem })

  # Turned on in the tray menu, which writes the entry.
  Set-ItemProperty -Path $RunKey -Name 'AIBucketMonitor' -Value $on
  $code = Invoke-SilentSetup 'update-startup-on'
  [void](Wait-Health 150)
  Check 'Start with Windows across updates' 'A silent update leaves it on after it was turned on' ($code -eq 0 -and (Get-RunValue) -eq $on) "exit code $code; entry: $(Get-RunValue)"
  $w = Invoke-SetupWizard @("/LOG=`"$(Join-Path $Evidence 'setup-update-wizard-on.log')`"")
  $h = Wait-Health 150
  Close-Browsers
  Check 'Start with Windows across updates' 'An update through the wizard leaves it on too, and starts the app again' ($w.completed -and (Get-RunValue) -eq $on -and [bool]$h) $(if ($w.completed) { "entry: $(Get-RunValue)" } else { $w.problem })
  if (-not (Get-RunValue)) { Set-ItemProperty -Path $RunKey -Name 'AIBucketMonitor' -Value $on }
}

# ---------------------------------------------------------------------------------------------
# 6c. A program file that Windows can't start: Setup must still be able to repair the app
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'A program file that cannot be started' {
  [void](Invoke-TrayExit)
  [void](Wait-Until { @(Get-AppProcesses).Count -eq 0 } 30)
  # What a damaged disk or security software can leave behind: the file is there, and it is not a program.
  Set-Content -Path $TrayExe -Value 'not a program' -Encoding ASCII
  $code = Invoke-SilentSetup 'repair'
  $size = (Get-Item $TrayExe).Length
  $repaired = $code -eq 0 -and $size -gt 20000
  Check 'A program file that cannot be started' 'Setup repairs the app instead of refusing' $repaired "exit code $code; program file is now $size bytes"
  if (-not $repaired) {
    # So that the rest of the test still has an app: without the file, Setup has nothing to ask.
    Remove-Item $TrayExe -Force -ErrorAction SilentlyContinue
    [void](Invoke-SilentSetup 'repair-after-removing-the-file')
  }
  Start-FromStartMenu
  $h = Wait-Health 150
  Close-Browsers
  Check 'A program file that cannot be started' 'The repaired app starts, with its data' ($h -and ($h.setupRequired -eq $false -or -not $State.setUp))
}

# ---------------------------------------------------------------------------------------------
# 7. Uninstall with the app running: No keeps everything; Yes removes the app and keeps the data
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Uninstall, answer No' {
  if (-not (Get-Health)) { Start-FromStartMenu; [void](Wait-Health 150) }
  Write-AppProcesses 'before the uninstaller'
  $before = @(Get-AppCoreProcesses)
  Start-Process -FilePath (Get-Uninstaller)
  $text = Answer-MessageBox 'uninstall-no' 'Are you sure you want to completely remove' 'No'
  Check 'Uninstall, answer No' 'The uninstaller asks first' ([bool]$text) "$text"
  [void](Wait-UninstallerGone 60)
  Start-Sleep -Seconds 3
  Write-AppProcesses 'after answering No'
  $after = @(Get-AppCoreProcesses)
  # One tray program and one server before, and the very same two after.
  $both = @($before -like 'AIBucketMonitor.exe *').Count -eq 1 -and @($before -like 'node.exe *').Count -eq 1
  Check 'Uninstall, answer No' 'The app keeps running, untouched' ((Get-Health) -and $both -and ($before -join ', ') -eq ($after -join ', ')) "tray program and server before: $($before -join ', '); after: $($after -join ', ')"
  Check 'Uninstall, answer No' 'Nothing was removed' ((Test-Path $UninstKey) -and (Test-Path $TrayExe) -and (Test-Path $StartMenu) -and (Test-Path $DesktopIcon) -and [bool](Get-RunValue))
}

Invoke-Phase 'Uninstall, keep the data' {
  if (-not (Get-Health)) { Start-FromStartMenu; [void](Wait-Health 150) }
  Start-Process -FilePath (Get-Uninstaller)
  $sure = Answer-MessageBox 'uninstall-yes' 'Are you sure you want to completely remove' 'Yes'
  $data = Answer-MessageBox 'keep-data' 'Also delete your AI Bucket Monitor data' 'No'
  Check 'Uninstall, keep the data' 'It asks whether to delete the data too' ([bool]$data) "$data"
  $done = Answer-MessageBox 'uninstall-done' 'removed from your computer|could not be removed|uninstall' 'OK' 180
  Check 'Uninstall, keep the data' 'It says the app was removed' ($done -match 'successfully removed') "$done"
  [void](Wait-UninstallerGone 120)
  $left = Get-Leftovers $true
  Check 'Uninstall, keep the data' 'Program, shortcuts, Apps entry, startup entry and processes are gone; the data stays' ($left.Count -eq 0) ($left -join '; ')
}

# ---------------------------------------------------------------------------------------------
# 8. Silent install over kept data, then a silent update over the running app
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Install again, silently' {
  $code = Invoke-SilentSetup 'again'
  Check 'Install again, silently' 'Silent install succeeds' ($code -eq 0 -and (Test-Path $TrayExe)) "exit code $code"
  Check 'Install again, silently' 'A silent first install does not start the app' (@(Get-AppProcesses).Count -eq 0)
  Check 'Install again, silently' 'Start with Windows is off unless asked for' (-not (Get-RunValue)) "$(Get-RunValue)"
  Start-FromStartMenu
  $h = Wait-Health 150
  Check 'Install again, silently' 'The app starts' ([bool]$h)
  if ($State.setUp) {
    Check 'Install again, silently' 'The kept data is used: no new setup' ($h -and $h.setupRequired -eq $false)
    Close-Browsers
    $r = Invoke-Helper 'login' 'after-reinstall'
    Check 'Install again, silently' 'The old password still signs in' ($r.ok -and $r.authenticated -eq $true) $(if ($r.ok) { '' } else { $r.error })
  }
  Close-Browsers

  Write-AppProcesses 'before the update'
  $old = @(Get-AppProcesses | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' } | ForEach-Object { $_.ProcessId })
  $code = Invoke-SilentSetup 'update-while-running'
  $h = Wait-Health 150
  Write-AppProcesses 'after the update'
  $new = @(Get-AppProcesses | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' } | ForEach-Object { $_.ProcessId })
  Check 'Install again, silently' 'A silent update over the running app succeeds' ($code -eq 0) "exit code $code"
  Check 'Install again, silently' 'The app is back by itself after the update' ($h -and $new.Count -eq 1 -and $old.Count -eq 1 -and $new[0] -ne $old[0]) "tray before: $($old -join ','); after: $($new -join ',')"
  if ($State.setUp) { Check 'Install again, silently' 'The data survived the update' ($h -and $h.setupRequired -eq $false) }
  Save-AppLogs 'after-update'
}

# ---------------------------------------------------------------------------------------------
# 9. Uninstall and delete the data; then the silent ways
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'Uninstall, delete the data' {
  if (-not (Get-Health)) { Start-FromStartMenu; [void](Wait-Health 150) }
  # What the app makes for someone who turned Grok on (server/providers/grok.ts): an empty working
  # folder for the Grok CLI. No Grok account is used here, so the folder is made by hand.
  $grokDir = Join-Path $DataDir 'grok\cwd'
  Info 'Uninstall, delete the data' 'Data folder before the uninstall' ((Get-ChildItem $DataDir -Force | ForEach-Object { $_.Name }) -join ', ')
  New-Item -ItemType Directory -Force $grokDir | Out-Null
  Start-Process -FilePath (Get-Uninstaller)
  $sure = Answer-MessageBox 'uninstall-yes-2' 'Are you sure you want to completely remove' 'Yes'
  $data = Answer-MessageBox 'delete-data' 'Also delete your AI Bucket Monitor data' 'Yes'
  Check 'Uninstall, delete the data' 'It asks whether to delete the data too' ([bool]$data)
  $done = Answer-MessageBox 'uninstall-done-2' 'removed from your computer|could not be removed|uninstall' 'OK' 180
  Check 'Uninstall, delete the data' 'It says the app was removed' ($done -match 'successfully removed') "$done"
  [void](Wait-UninstallerGone 120)
  $left = Get-Leftovers $false
  Check 'Uninstall, delete the data' 'Nothing is left, the data included (also a Grok user''s folder)' ($left.Count -eq 0) ($left -join '; ')
  if (Test-Path $DataDir) { Remove-Item $DataDir -Recurse -Force -ErrorAction SilentlyContinue }
}

Invoke-Phase 'Silent uninstall' {
  $code = Invoke-SilentSetup 'for-silent-uninstall'
  Start-FromStartMenu
  $h = Wait-Health 150
  Check 'Silent uninstall' 'Fresh install and start for this step' ($code -eq 0 -and $h -and $h.setupRequired -eq $true) "exit code $code; setup required: $($h.setupRequired)"
  Close-Browsers
  $code = Invoke-SilentUninstall 'keep-data'
  $left = Get-Leftovers $true
  Check 'Silent uninstall' 'A silent uninstall stops the running app and keeps the data' ($left.Count -eq 0) "exit code $code; $($left -join '; ')"
  $code = Invoke-SilentSetup 'for-delete-data'
  # Also here the program file may be one Windows can't start; the app must still be removable.
  Set-Content -Path $TrayExe -Value 'not a program' -Encoding ASCII
  $code = Invoke-SilentUninstall 'delete-data' @('/DELETEDATA=1')
  $left = Get-Leftovers $false
  Check 'Silent uninstall' 'With /DELETEDATA=1 nothing is left, also when the program file can no longer be started' ($left.Count -eq 0) "exit code $code; $($left -join '; ')"
}

# ---------------------------------------------------------------------------------------------
# 10. An update from an earlier release, over the running app, with someone's settings and data in it
# ---------------------------------------------------------------------------------------------

Invoke-Phase 'An earlier release' {
  $phase = 'An earlier release'
  if (-not $OlderInstaller) { Skip $phase 'Update from an earlier release' 'no earlier installer was given'; return }
  if ((Test-Path $UninstKey) -or (Test-Path $DataDir)) { Skip $phase 'Update from an earlier release' 'the app or its data is still on the machine at this point'; return }
  $file = Get-Item $OlderInstaller
  $State.olderVersion = ([string]$file.VersionInfo.ProductVersion).Trim()
  Info $phase 'Installer' "$($file.Name), $($file.Length) bytes, version $($State.olderVersion), SHA-256 $((Get-FileHash $OlderInstaller -Algorithm SHA256).Hash.ToLower())"
  Check $phase 'It is another version than the one under test' ($State.olderVersion -and $State.olderVersion -ne $ExpectedVersion) "$($State.olderVersion), to be updated to $ExpectedVersion"
  $code = Invoke-SilentSetup 'earlier-release' @('/TASKS="desktopicon,startwithwindows"') $OlderInstaller
  $u = Get-ItemProperty -Path $UninstKey -ErrorAction SilentlyContinue
  Check $phase 'It installs' ($code -eq 0 -and $u -and $u.DisplayVersion -eq $State.olderVersion) "exit code $code; Settings > Apps says $($u.DisplayVersion)"
  if ($code -ne 0 -or -not $u) { return }
  Start-FromStartMenu
  $h = Wait-Health 150
  Close-Browsers
  Check $phase 'It starts and asks for setup' ($h -and $h.setupRequired -eq $true)
  if (-not $h) { return }
  $codeFile = Join-Path $DataDir 'setup-code.txt'
  if (-not (Test-Path $codeFile)) { Skip $phase 'Setup in the browser' 'no setup code'; return }
  $setupCode = (Get-Content $codeFile -Raw).Trim()
  $r = Invoke-Helper 'setup' 'earlier-first-run' $setupCode
  Check $phase 'Set up with a password, in the browser' ($r.ok -and $r.authenticated -eq $true -and $r.updateCheck.json.currentVersion -eq $State.olderVersion) $(if ($r.ok) { "the app says it is $($r.updateCheck.json.currentVersion)" } else { $r.error })
  if (-not $r.ok) { return }
  # What someone has changed by the time an update arrives.
  $s = Invoke-Helper 'seed' 'earlier-changed'
  Check $phase 'Changed the theme and the alert levels, and typed in a value' ($s.ok -and $s.theme -eq 'light' -and $s.alertLevels -eq '60,90' -and $s.manualValues -match 'Typed in before the update = 42') $(if ($s.ok) { "theme: $($s.theme); alert levels: $($s.alertLevels); values: $($s.manualValues)" } else { $s.error })
  if (-not $s.ok) { return }
  $State.before = $s
  $State.dbCreated = (Get-Item (Join-Path $DataDir 'monitor.db')).CreationTimeUtc

  # Connected to Claude Code by the earlier release, the way it did that then. Claude Code's installer
  # puts its folder on PATH for programs started afterwards, so the app is started again with it there,
  # as on a PC where Claude Code was installed first. Whatever this Connect answers and leaves behind
  # is recorded: the update has to cope with it.
  if (Test-Path $ClaudeExe) {
    [void](Invoke-TrayExit)
    [void](Wait-Until { @(Get-AppProcesses).Count -eq 0 } 30)
    $savedPath = $env:PATH
    $env:PATH = "$(Split-Path $ClaudeExe);$savedPath"
    try {
      Start-FromStartMenu
      [void](Wait-Health 150)
      Close-Browsers
    } finally {
      $env:PATH = $savedPath
    }
    $c = Invoke-Helper 'post' 'earlier-connect' '/api/providers/claude/connect'
    $settings = Join-Path $ClaudeDir 'settings.json'
    $json = if (Test-Path $settings) { Get-Content $settings -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
    $State.earlierLine = if ($json -and $json.statusLine) { [string]$json.statusLine.command } else { '' }
    $earlierPlugin = [bool]($json -and $json.enabledPlugins -and $json.enabledPlugins.'ai-bucket-monitor-usage@ai-bucket-monitor' -eq $true)
    $State.earlierConnect = "HTTP $($c.response.status)$(if ($c.response.error) { ': ' + $c.response.error }); plugin on: $earlierPlugin; status line: $(if ($State.earlierLine) { 'yes' } else { 'none' })"
    Info $phase 'Connect Claude Code, as the earlier release does it' "$($State.earlierConnect)$(if ($State.earlierLine) { ' (' + $State.earlierLine + ')' })"
    if (Test-Path $settings) { Copy-Item $settings (Join-Path $Evidence 'claude-settings-earlier-connect.json') -Force }
  } else {
    Info $phase 'Connect Claude Code, as the earlier release does it' 'not done: Claude Code is not on this machine'
  }
  Save-AppLogs 'earlier-release'
  $State.earlierReady = $true
}

Invoke-Phase 'Update from the earlier release' {
  $phase = 'Update from the earlier release'
  if (-not $OlderInstaller) { return }
  if (-not $State.earlierReady) { Skip $phase 'All steps' 'the earlier release was not installed and set up'; return }
  $runBefore = Get-RunValue
  Check $phase 'Before the update the app is running, and Start with Windows is on' ((Get-Health) -and [bool]$runBefore) "entry: $runBefore"
  Write-AppProcesses 'before the update from the earlier release'
  $oldTray = @(Get-AppProcesses | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' } | ForEach-Object { $_.ProcessId })
  Close-Browsers

  # As someone would do it: run the new installer and click through it, with the old version still running.
  $w = Invoke-SetupWizard @("/LOG=`"$(Join-Path $Evidence 'setup-update-from-earlier.log')`"")
  Check $phase 'Setup ran from the first page to Finish, over the running earlier release' $w.completed $(if ($w.completed) { "$($w.pages.Count) pages: " + ($w.pages -join ' | ') } else { $w.problem })
  if (-not $w.completed) {
    # Go on with a silent update, so the rest of this part still says something.
    $code = Invoke-SilentSetup 'update-from-earlier-instead'
    Info $phase 'Silent update instead' "exit code $code"
  }
  $h = Wait-Health 150
  if ($w.completed) { Check $phase 'Finish started the app again' ([bool]$h) $(if ($h) { 'the server answered' } else { 'no answer on 127.0.0.1:4829 after 150 s' }) }
  if (-not $h) { Start-FromStartMenu; $h = Wait-Health 150 }
  Close-Browsers
  Start-Sleep -Seconds 5
  Write-AppProcesses 'after the update from the earlier release'
  Save-DesktopShot 'after-update-from-earlier'

  $u = Get-ItemProperty -Path $UninstKey -ErrorAction SilentlyContinue
  $pkg = ''
  try { $pkg = [string](Get-Content (Join-Path $AppDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch { }
  Check $phase 'The new version is installed' ($u -and $u.DisplayVersion -eq $ExpectedVersion -and $pkg -eq $ExpectedVersion) "Settings > Apps says $($u.DisplayVersion); the program folder has $pkg"
  $procs = @(Get-AppProcesses)
  $tray = @($procs | Where-Object { $_.Name -eq 'AIBucketMonitor.exe' })
  $node = @($procs | Where-Object { $_.Name -eq 'node.exe' })
  $nodeExe = Join-Path $AppDir 'node\node.exe'
  $newTray = @($tray | ForEach-Object { $_.ProcessId })
  $sameTray = @($newTray | Where-Object { $oldTray -contains $_ })
  Check $phase 'One tray program runs, a new one, and the server runs on the bundled Node.js' ($tray.Count -eq 1 -and $sameTray.Count -eq 0 -and $node.Count -ge 1 -and @($node | Where-Object { $_.ExecutablePath -ne $nodeExe }).Count -eq 0) "tray before: $($oldTray -join ','); after: $($newTray -join ','); Node.js $(& $nodeExe --version)"
  $listen = @(Get-Listeners)
  Check $phase 'It listens on this PC only (127.0.0.1)' ($listen.Count -ge 1 -and @($listen | Where-Object { $_.LocalAddress -ne '127.0.0.1' }).Count -eq 0) (($listen | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort)" }) -join ', ')
  Check $phase 'It still knows the password: no new setup' ($h -and $h.setupRequired -eq $false)
  $db = Get-Item (Join-Path $DataDir 'monitor.db') -ErrorAction SilentlyContinue
  Check $phase 'The database is the file the earlier release made' ($db -and $db.CreationTimeUtc -eq $State.dbCreated) "created $($State.dbCreated.ToString('HH:mm:ss')) UTC, $($db.Length) bytes now"
  Check $phase 'Start with Windows is as it was' ((Get-RunValue) -eq $runBefore) "$(Get-RunValue)"
  $shell = New-Object -ComObject WScript.Shell
  $links = 'AI Bucket Monitor', 'Stop AI Bucket Monitor', 'Reset admin password', 'Uninstall AI Bucket Monitor'
  $bad = @($links | Where-Object { $l = Join-Path $StartMenu "$_.lnk"; -not (Test-Path $l) -or -not (Test-Path $shell.CreateShortcut($l).TargetPath) })
  if (-not (Test-Path $DesktopIcon) -or -not (Test-Path $shell.CreateShortcut($DesktopIcon).TargetPath)) { $bad += 'the desktop shortcut' }
  Check $phase 'The shortcuts point at files that exist' ($bad.Count -eq 0) $(if ($bad.Count) { 'wrong: ' + ($bad -join ', ') } else { '' })

  $r = Invoke-Helper 'login' 'after-update-from-earlier'
  Check $phase 'The password set in the earlier release signs in' ($r.ok -and $r.authenticated -eq $true) $(if ($r.ok) { '' } else { $r.error })
  if ($r.ok) {
    $b = $State.before
    Check $phase 'The theme, the alert levels and the typed-in value are kept' ($r.theme -eq $b.theme -and $r.alertLevels -eq $b.alertLevels -and $r.manualValues -eq $b.manualValues) "theme: $($r.theme); alert levels: $($r.alertLevels); values: $($r.manualValues)"
    $monitoringBefore = ($b.monitoring | ConvertTo-Json -Compress)
    $monitoringAfter = ($r.monitoring | ConvertTo-Json -Compress)
    Check $phase 'Each provider is on or off as before' ($monitoringBefore -eq $monitoringAfter) "before: $monitoringBefore; after: $monitoringAfter"
  }
  $errLog = Join-Path $DataDir 'logs\server.err.log'
  $errText = if (Test-Path $errLog) { (Get-Content $errLog -Raw) } else { '' }
  Info $phase 'Server error log' $(if ($errText -and $errText.Trim()) { ($errText.Trim() -split "`n" | Select-Object -Last 3) -join ' / ' } else { 'empty' })

  # The earlier release's Connect wrote a status line whose command needs Node.js on PATH, which this
  # machine does not have (and left it there even when it could not install the plugin). Connect in
  # this version takes it back and keeps the plugin; Disconnect removes what either version added.
  if ($r.ok -and (Test-Path $ClaudeExe)) {
    $ours = 'ai-bucket-monitor|AIBucketMonitor|AI Bucket Monitor'
    $settings = Join-Path $ClaudeDir 'settings.json'
    $c = Invoke-Helper 'post' 'connect-after-update' '/api/providers/claude/connect'
    $json = if (Test-Path $settings) { Get-Content $settings -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
    $line = if ($json -and $json.statusLine) { [string]$json.statusLine.command } else { '' }
    $plugin = [bool]($json -and $json.enabledPlugins -and $json.enabledPlugins.'ai-bucket-monitor-usage@ai-bucket-monitor' -eq $true)
    if (Test-Path $settings) { Copy-Item $settings (Join-Path $Evidence 'claude-settings-connect-after-update.json') -Force }
    Check $phase 'Connect in the new version turns the plugin on and leaves no status line that could not start here' ($c.ok -and $c.response.ok -eq $true -and $plugin -and -not $line) "HTTP $($c.response.status)$(if ($c.response.error) { ': ' + $c.response.error }); plugin on: $plugin; status line: $(if ($line) { $line } else { 'none' }). The earlier release's Connect had answered $($State.earlierConnect)"
    $d = Invoke-Helper 'post' 'disconnect-after-update' '/api/providers/claude/disconnect'
    $traces = New-Object System.Collections.ArrayList
    foreach ($f in $settings, (Join-Path $ClaudeDir 'plugins\known_marketplaces.json'), (Join-Path $ClaudeDir 'plugins\installed_plugins.json')) {
      if ((Test-Path $f) -and @(Select-String -Path $f -Pattern $ours -List).Count -gt 0) { [void]$traces.Add((Split-Path $f -Leaf)) }
    }
    Check $phase 'Disconnect in the new version removes what either version added to Claude Code' ($d.ok -and $d.response.ok -eq $true -and $traces.Count -eq 0) $(if ($traces.Count) { 'still mentioned in: ' + ($traces -join ', ') } else { "HTTP $($d.response.status)" })
  } elseif (Test-Path $ClaudeExe) {
    Skip $phase 'Connect and Disconnect after the update' 'signing in after the update failed'
  }
  Close-Browsers
  Save-AppLogs 'after-update-from-earlier'
}

Invoke-Phase 'After the update from the earlier release' {
  if (-not $OlderInstaller -or -not (Test-Path $UninstKey)) { return }
  $code = Invoke-SilentUninstall 'after-update-from-earlier' @('/DELETEDATA=1')
  $left = Get-Leftovers $false
  Check 'Update from the earlier release' 'A silent uninstall with /DELETEDATA=1 leaves nothing afterwards' ($left.Count -eq 0) "exit code $code; $($left -join '; ')"
  if (Test-Path $DataDir) { Remove-Item $DataDir -Recurse -Force -ErrorAction SilentlyContinue }
}

Invoke-Phase 'At the end' {
  $mentions =@(Get-ChildItem $ClaudeDir -Recurse -File -Include '*.json' -ErrorAction SilentlyContinue | Where-Object { $_.Length -lt 2MB } | Select-String -Pattern 'ai-bucket-monitor|AIBucketMonitor' -List -ErrorAction SilentlyContinue | ForEach-Object { $_.Path.Substring($ClaudeDir.Length) })
  # Claude Code keeps its own copy of a removed plugin for a while (plugins\cache); that is its to clean up.
  $settingsMentions = @($mentions | Where-Object { $_ -notmatch '^\\plugins\\cache\\' })
  Check 'At the end' 'Claude Code''s settings have no trace of the app' ($settingsMentions.Count -eq 0) ($settingsMentions -join ', ')
  $cache = Join-Path $ClaudeDir 'plugins\cache\ai-bucket-monitor'
  Info 'At the end' 'Claude Code''s cached copy of the removed plugin' $(if (Test-Path $cache) { 'still there: ' + ((Get-ChildItem $cache -Recurse -Force | Select-Object -First 12 | ForEach-Object { $_.FullName.Substring($cache.Length) }) -join ', ') } else { 'gone' })
  $stray = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine -match 'AI Bucket Monitor|AIBucketMonitor' -and $_.ProcessId -ne $PID -and $_.Name -notmatch '^(powershell|pwsh|Runner\.Worker|Runner\.Listener)' })
  Check 'At the end' 'No process of the app is left' ($stray.Count -eq 0) (($stray | ForEach-Object { $_.Name }) -join ', ')
  Save-DesktopShot 'end'
}

# ---------------------------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------------------------

$Results | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $Evidence 'results.json') -Encoding UTF8
$fails = @($Results | Where-Object { $_.status -eq 'FAIL' })
$md = New-Object System.Collections.ArrayList
[void]$md.Add("## Clean-machine install test: $(Split-Path $Installer -Leaf)")
[void]$md.Add('')
[void]$md.Add("$(@($Results | Where-Object { $_.status -eq 'PASS' }).Count) passed, $($fails.Count) failed, $(@($Results | Where-Object { $_.status -eq 'NOT TESTED' }).Count) not tested.")
[void]$md.Add('')
[void]$md.Add('| Result | Step | Check | Detail |')
[void]$md.Add('|---|---|---|---|')
foreach ($r in $Results) { [void]$md.Add(('| {0} | {1} | {2} | {3} |' -f $r.status, $r.phase, $r.name, (([string]$r.detail) -replace '\|', '/' -replace '\r?\n', ' '))) }
$md | Set-Content (Join-Path $Evidence 'results.md') -Encoding UTF8
if ($env:GITHUB_STEP_SUMMARY) { $md | Add-Content $env:GITHUB_STEP_SUMMARY -Encoding UTF8 }
Write-Host ''
Write-Host "$(@($Results | Where-Object { $_.status -eq 'PASS' }).Count) passed, $($fails.Count) failed."
if ($fails.Count -gt 0) { exit 1 }

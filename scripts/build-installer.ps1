<#
  Builds the Windows installer:

      release\AIBucketMonitor-Setup-<version>.exe
      release\SHA256SUMS.txt

  It stages a clean program folder (scripts\stage-release.ps1), then runs the Inno Setup 6 compiler
  on installer\AIBucketMonitor.iss. The version comes from package.json.

  Usage:  .\scripts\build-installer.ps1 [-SkipStage] [-SkipTypecheck]
          npm run package

  -SkipStage       reuse release\stage as it is (built earlier by stage-release.ps1)
  -SkipTypecheck   passed on to stage-release.ps1 (do not ship a build made this way)

  Code signing (optional). Without it the installer is UNSIGNED and Windows SmartScreen will warn
  users. Set one of these in the environment of the build, never in a file:
    ABM_SIGN_PFX + ABM_SIGN_PFX_PASSWORD   a code-signing certificate file and its password
    ABM_SIGN_THUMBPRINT                    the SHA-1 thumbprint of a certificate in the Windows store
    ABM_SIGN_TIMESTAMP_URL                 RFC 3161 timestamp server (default http://timestamp.digicert.com;
                                           "none" skips timestamping: internal test builds only)
  signtool.exe is found on the PATH or in the Windows SDK. Secrets are passed to signtool and are
  never written to a file or printed.

  Environment (optional):
    ABM_ISCC           full path to ISCC.exe (Inno Setup 6) when it is somewhere unusual
    ABM_RELEASE_DIR    build output folder (default: release\ in the source folder); must be new or empty
#>
[CmdletBinding()]
param(
  [switch]$SkipStage,
  [switch]$SkipTypecheck
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

function Write-Step([string]$Message) { Write-Host ('  > ' + $Message) -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host ('    ' + $Message) -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host ('  ! ' + $Message) -ForegroundColor Yellow }
function Stop-Build([string]$Message) {
  Write-Host ''
  Write-Host ('  ERROR: ' + $Message) -ForegroundColor Red
  exit 1
}
function Format-Size([long]$Bytes) {
  if ($Bytes -ge 1MB) { return ('{0:N1} MB' -f ($Bytes / 1MB)) }
  return ('{0:N0} KB' -f ($Bytes / 1KB))
}

# Same output folder as stage-release.ps1 (release\ in the source folder, or ABM_RELEASE_DIR).
$ReleaseDir = if ($env:ABM_RELEASE_DIR) { [IO.Path]::GetFullPath($env:ABM_RELEASE_DIR) } else { Join-Path $Root 'release' }
$StageDir = Join-Path $ReleaseDir 'stage'
$IssFile = Join-Path $Root 'installer\AIBucketMonitor.iss'

Write-Host ''
Write-Host '  AI Bucket Monitor - build installer' -ForegroundColor White
Write-Host '  -----------------------------------'

# ---- Version ------------------------------------------------------------------------------------
$pkg = Get-Content -LiteralPath (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
$Version = [string]$pkg.version
$vm = [regex]::Match($Version, '^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$')
if (-not $vm.Success) { Stop-Build ('package.json version "' + $Version + '" is not MAJOR.MINOR.PATCH.') }
$FourPartVersion = $vm.Groups[1].Value + '.' + $vm.Groups[2].Value + '.' + $vm.Groups[3].Value + '.0'
Write-Step ('Version ' + $Version)

# ---- Inno Setup compiler --------------------------------------------------------------------------
function Find-Iscc {
  $candidates = @()
  if ($env:ABM_ISCC) { $candidates += $env:ABM_ISCC }
  $onPath = Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($onPath) { $candidates += $onPath.Source }
  if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe') }
  if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles 'Inno Setup 6\ISCC.exe') }
  if (${env:ProgramFiles(x86)}) { $candidates += (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe') }
  foreach ($c in $candidates) { if ($c -and (Test-Path -LiteralPath $c -PathType Leaf)) { return $c } }
  return $null
}
$Iscc = Find-Iscc
if (-not $Iscc) {
  Stop-Build 'Inno Setup 6 (ISCC.exe) was not found. Install it from https://jrsoftware.org/isinfo.php (the per-user install is fine), or set ABM_ISCC to its path.'
}
Write-Ok ('Inno Setup: ' + $Iscc)

# ---- Signing configuration ------------------------------------------------------------------------
$SignMode = 'none'
if ($env:ABM_SIGN_PFX) {
  if (-not (Test-Path -LiteralPath $env:ABM_SIGN_PFX -PathType Leaf)) { Stop-Build 'ABM_SIGN_PFX is set but that file does not exist.' }
  if (-not $env:ABM_SIGN_PFX_PASSWORD) { Stop-Build 'ABM_SIGN_PFX is set but ABM_SIGN_PFX_PASSWORD is not.' }
  $SignMode = 'pfx'
} elseif ($env:ABM_SIGN_THUMBPRINT) {
  $SignMode = 'thumbprint'
}
$SignTool = $null
if ($SignMode -ne 'none') {
  $found = Get-Command signtool.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $SignTool = $found.Source }
  if (-not $SignTool) {
    $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
    if (Test-Path -LiteralPath $kits) {
      $SignTool = Get-ChildItem -LiteralPath $kits -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '\\x64\\' } | Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
    }
  }
  if (-not $SignTool) {
    Write-Warn 'Signing was requested but signtool.exe was not found (install the Windows SDK). The build will be UNSIGNED.'
    $SignMode = 'none'
  }
}
$TimestampUrl = if ($env:ABM_SIGN_TIMESTAMP_URL) { $env:ABM_SIGN_TIMESTAMP_URL } else { 'http://timestamp.digicert.com' }
$Signed = $false

# Runs a native program with all of its output discarded and returns its exit code. (Windows PowerShell
# turns a native program's stderr into errors, which "Stop" would raise before the exit code is looked at.)
function Invoke-Quiet([string]$Exe, [string[]]$Arguments) {
  $saved = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & $Exe @Arguments *> $null } finally { $ErrorActionPreference = $saved }
  return $LASTEXITCODE
}

function Invoke-Sign([string]$File) {
  if ($SignMode -eq 'none') { return }
  $signArgs = @('sign', '/fd', 'SHA256')
  # Without a timestamp the signature stops being valid when the certificate expires: use "none" only for
  # internal test builds.
  if ($TimestampUrl -ne 'none') { $signArgs += @('/tr', $TimestampUrl, '/td', 'SHA256') }
  $signArgs += @('/d', 'AI Bucket Monitor')
  if ($SignMode -eq 'pfx') { $signArgs += @('/f', $env:ABM_SIGN_PFX, '/p', $env:ABM_SIGN_PFX_PASSWORD) }
  else { $signArgs += @('/sha1', $env:ABM_SIGN_THUMBPRINT) }
  $signArgs += $File
  # signtool's output is discarded: it must never carry a secret into a log. Only the result is reported.
  $code = Invoke-Quiet $SignTool $signArgs
  if ($code -ne 0) { Stop-Build ('Signing ' + (Split-Path -Leaf $File) + ' failed (signtool exit code ' + $code + ').') }
  $code = Invoke-Quiet $SignTool @('verify', '/pa', $File)
  if ($code -ne 0) {
    Stop-Build ((Split-Path -Leaf $File) + ' was signed, but Windows does not trust the signature (signtool verify exit code ' + $code +
      '). A certificate from a public code-signing authority is needed for the signature to verify.')
  }
  Write-Ok ('signed and verified: ' + (Split-Path -Leaf $File))
  $script:Signed = $true
}

# ---- Stage ------------------------------------------------------------------------------------------
if ($SkipStage) {
  if (-not (Test-Path -LiteralPath (Join-Path $StageDir 'AIBucketMonitor.exe'))) {
    Stop-Build 'There is no staged folder to reuse. Run without -SkipStage (or run scripts\stage-release.ps1 first).'
  }
  Write-Warn ('Reusing the existing staged folder: ' + $StageDir)
} else {
  Write-Step 'Staging the program folder'
  $stageArgs = @{}
  if ($SkipTypecheck) { $stageArgs.SkipTypecheck = $true }
  & (Join-Path $PSScriptRoot 'stage-release.ps1') @stageArgs
  if ($LASTEXITCODE -ne 0) { Stop-Build 'Staging failed (see above).' }
}

# ---- Sign the tray host before it is packed ----------------------------------------------------------
if ($SignMode -ne 'none') {
  Write-Step 'Signing AIBucketMonitor.exe'
  Invoke-Sign (Join-Path $StageDir 'AIBucketMonitor.exe')
}

# ---- Compile the installer -------------------------------------------------------------------------------
$Setup = Join-Path $ReleaseDir ('AIBucketMonitor-Setup-' + $Version + '.exe')
if (Test-Path -LiteralPath $Setup) { Remove-Item -LiteralPath $Setup -Force }
Write-Step 'Compiling the installer'
$isccArgs = @(
  '/Qp',
  ('/DMyAppVersion=' + $Version),
  ('/DMyVersionInfo=' + $FourPartVersion),
  ('/DStageDir=' + $StageDir),
  ('/DOutputDir=' + $ReleaseDir),
  $IssFile
)
& $Iscc @isccArgs
if ($LASTEXITCODE -ne 0) { Stop-Build ('Inno Setup failed (exit code ' + $LASTEXITCODE + ').') }
if (-not (Test-Path -LiteralPath $Setup -PathType Leaf)) { Stop-Build ('Inno Setup finished but ' + $Setup + ' was not created.') }

if ($SignMode -ne 'none') {
  Write-Step 'Signing the installer'
  Invoke-Sign $Setup
}

# ---- Checksums ------------------------------------------------------------------------------------------
Write-Step 'Writing SHA256SUMS.txt'
$hash = (Get-FileHash -LiteralPath $Setup -Algorithm SHA256).Hash.ToLowerInvariant()
$sumsPath = Join-Path $ReleaseDir 'SHA256SUMS.txt'
[IO.File]::WriteAllText($sumsPath, ($hash + '  ' + (Split-Path -Leaf $Setup) + "`n"), (New-Object Text.UTF8Encoding($false)))

# ---- Report ---------------------------------------------------------------------------------------------
$stageSize = (Get-ChildItem -LiteralPath $StageDir -Recurse -Force -File | Measure-Object -Property Length -Sum).Sum
Write-Host ''
Write-Host ('  Installer: ' + $Setup) -ForegroundColor Green
Write-Host ('  Size:      ' + (Format-Size (Get-Item -LiteralPath $Setup).Length) + '   (installed folder: ' + (Format-Size $stageSize) + ')')
Write-Host ('  SHA-256:   ' + $hash)
Write-Host ('  Checksums: ' + $sumsPath)
if ($Signed) {
  Write-Host '  Signing:   signed with the certificate named in the environment.' -ForegroundColor Green
} else {
  Write-Host ''
  Write-Host '  UNSIGNED build: Windows SmartScreen will show an "unrecognized app" warning when this is run.' -ForegroundColor Yellow
  Write-Host '  Set ABM_SIGN_PFX + ABM_SIGN_PFX_PASSWORD (or ABM_SIGN_THUMBPRINT) to sign it.' -ForegroundColor Yellow
}
if ($SkipTypecheck) { Write-Warn 'Built with -SkipTypecheck: do not publish this build.' }
Write-Host ''
exit 0

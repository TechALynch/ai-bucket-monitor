# Compiles the tray host (AIBucketMonitor.exe) from desktop\*.cs with the C# compiler that ships with
# Windows (.NET Framework 4.x). Used by stage-release.ps1, and by verify-stage.ps1 in the release
# workflow's signing job, which builds its own copy from the checked-out source instead of signing the
# one the build job made.
# Copyright (c) 2026 AJACE Holdings LLC. MIT License.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Build-TrayHost.ps1 -Root . -OutFile release\stage\AIBucketMonitor.exe

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$OutFile
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath $Root).Path

$pkg = Get-Content -LiteralPath (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
$Version = [string]$pkg.version
$vm = [regex]::Match($Version, '^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$')
if (-not $vm.Success) { throw ('package.json version "' + $Version + '" is not MAJOR.MINOR.PATCH.') }
$FourPartVersion = $vm.Groups[1].Value + '.' + $vm.Groups[2].Value + '.' + $vm.Groups[3].Value + '.0'

$Csc = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $Csc)) { $Csc = Join-Path $env:windir 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path -LiteralPath $Csc)) { throw 'The .NET Framework C# compiler (csc.exe) was not found under the Windows folder.' }

$work = Join-Path ([IO.Path]::GetTempPath()) ('abm-tray-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $work | Out-Null
try {
  $assemblyInfo = Get-Content -LiteralPath (Join-Path $Root 'desktop\AssemblyInfo.cs') -Raw
  $assemblyInfo = [regex]::Replace($assemblyInfo, 'AssemblyVersion\("[^"]*"\)', ('AssemblyVersion("' + $FourPartVersion + '")'))
  $assemblyInfo = [regex]::Replace($assemblyInfo, 'AssemblyFileVersion\("[^"]*"\)', ('AssemblyFileVersion("' + $FourPartVersion + '")'))
  $assemblyInfo = [regex]::Replace($assemblyInfo, 'AssemblyInformationalVersion\("[^"]*"\)', ('AssemblyInformationalVersion("' + $Version + '")'))
  $assemblyInfoOut = Join-Path $work 'AssemblyInfo.cs'
  [IO.File]::WriteAllText($assemblyInfoOut, $assemblyInfo, (New-Object Text.UTF8Encoding($false)))

  $outDir = Split-Path -Parent ([IO.Path]::GetFullPath($OutFile))
  if (-not (Test-Path -LiteralPath $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
  $icon = Join-Path $Root 'assets\ai-bucket-monitor.ico'
  $cscArgs = @(
    '/nologo', '/target:winexe', '/optimize+', '/debug-', '/warn:4', '/warnaserror+',
    ('/out:' + [IO.Path]::GetFullPath($OutFile)),
    ('/win32icon:' + $icon),
    ('/win32manifest:' + (Join-Path $Root 'desktop\AIBucketMonitor.manifest')),
    ('/resource:' + $icon + ',AIBucketMonitor.ico'),
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
    (Join-Path $Root 'desktop\AIBucketMonitor.cs'),
    $assemblyInfoOut
  )
  $cscOutput = & $Csc @cscArgs 2>&1
  if ($LASTEXITCODE -ne 0) {
    $cscOutput | ForEach-Object { Write-Host ('    ' + $_) -ForegroundColor Red }
    throw 'Compiling the tray host failed.'
  }
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}

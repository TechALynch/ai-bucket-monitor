<#
  Creates (or updates) a desktop icon that starts AI Bucket Monitor with no console window and
  opens it in Google Chrome.

  Usage:  .\scripts\Create-DesktopShortcut.ps1 [-ChromeProfile Default] [-Browser chrome|default]
  -ChromeProfile  the Chrome profile folder to open it in ("Default" is your first profile;
                  others are "Profile 1", "Profile 2", ...). Leave empty for Chrome's last-used profile.
#>
param(
  [string]$ChromeProfile = 'Default',
  [ValidateSet('default', 'chrome')][string]$Browser = 'chrome',
  [string]$Name = 'AI Bucket Monitor'
)

$ErrorActionPreference = 'Stop'
$AppRoot = Split-Path -Parent $PSScriptRoot
$vbs = Join-Path $AppRoot 'scripts\launch-hidden.vbs'
$icon = Join-Path $AppRoot 'assets\ai-bucket-monitor.ico'
$desktop = [Environment]::GetFolderPath('Desktop')
$lnkPath = Join-Path $desktop "$Name.lnk"

$arguments = "`"$vbs`" $Browser"
if ($ChromeProfile -and $Browser -eq 'chrome') { $arguments += " `"$ChromeProfile`"" }

$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($lnkPath)
$lnk.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$lnk.Arguments = $arguments
$lnk.WorkingDirectory = $AppRoot
$lnk.Description = 'Open AI Bucket Monitor (starts the local server if needed)'
if (Test-Path -LiteralPath $icon) { $lnk.IconLocation = "$icon,0" }
$lnk.Save()

Write-Host ''
Write-Host "  Desktop icon ready: $lnkPath" -ForegroundColor Green
if ($Browser -eq 'chrome') {
  $who = if ($ChromeProfile) { "Chrome profile `"$ChromeProfile`"" } else { 'Chrome' }
  Write-Host "  It opens the dashboard in $who."
}
Write-Host ''

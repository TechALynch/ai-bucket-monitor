<#
  Resets the dashboard's admin password from this PC. Works whether or not the server is running.
  Every signed-in browser is signed out. Use -Unlock to only clear a sign-in lockout.
#>
param([switch]$Unlock)

$AppRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $AppRoot
$nodeArgs = @('--disable-warning=ExperimentalWarning', 'server/cli/reset-password.ts')
if ($Unlock) { $nodeArgs += '--unlock' }
Write-Host ''
& node @nodeArgs
Write-Host ''
Read-Host '  Press Enter to close'

# Checks a staged program folder (release\stage) against the checked-out source before anything in it
# is signed. The release workflow builds the stage in a job that runs third-party npm code (tests, the
# dashboard build); its signing job runs this script first, so a build step that tampered with the
# stage can't get its changes signed:
#
#   - the tray host is compiled again here from desktop\*.cs, and that copy replaces the staged one;
#   - every staged server, shared, bridge, plugin, asset, script and src file must be byte-for-byte the
#     file in the checkout, and nothing else may be at the top level;
#   - the staged node_modules must match a fresh `npm ci --omit=dev --ignore-scripts` of the checkout's
#     lockfile (no package's install scripts run);
#   - node\node.exe must carry a valid Authenticode signature from the OpenJS Foundation.
#
# Not covered: dist\ (the built dashboard). Rebuilding it here would mean running the build tools in
# the signing job, which is what the split avoids. docs/RELEASING.md describes this limit.
# Copyright (c) 2026 AJACE Holdings LLC. MIT License.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\verify-stage.ps1 [-StageDir release\stage]

[CmdletBinding()]
param(
  [string]$StageDir = '',
  # Skip rebuilding the tray host (for a quick local check of an existing stage).
  [switch]$KeepTrayHost
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (-not $StageDir) { $StageDir = Join-Path $Root 'release\stage' }
if (-not (Test-Path -LiteralPath $StageDir -PathType Container)) { Write-Host "No staged folder at $StageDir" -ForegroundColor Red; exit 1 }
$StageDir = (Resolve-Path -LiteralPath $StageDir).Path
$problems = New-Object System.Collections.Generic.List[string]

function Get-Hash([string]$Path) { return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash }
function Get-Files([string]$Dir) {
  if (-not (Test-Path -LiteralPath $Dir)) { return @() }
  $base = (Resolve-Path -LiteralPath $Dir).Path.TrimEnd('\') + '\'
  return @(Get-ChildItem -LiteralPath $Dir -Recurse -Force -File | ForEach-Object { $_.FullName.Substring($base.Length) })
}

Write-Host ''
Write-Host '  Verifying the staged app against this checkout' -ForegroundColor White
Write-Host ('  Stage: ' + $StageDir)

# 1. Nothing unexpected at the top level.
$expectedTop = @('AIBucketMonitor.exe', 'node', 'server', 'shared', 'dist', 'bridge', 'claude-plugin', 'scripts', 'assets', 'node_modules', 'src',
  'package.json', 'LICENSE', 'README.md', 'SECURITY.md', 'node-LICENSE.txt', 'THIRD-PARTY-NOTICES.txt')
foreach ($item in (Get-ChildItem -LiteralPath $StageDir -Force)) {
  if ($expectedTop -notcontains $item.Name) { $problems.Add('unexpected top-level item: ' + $item.Name) }
}

# 2. Source, scripts and assets: byte-for-byte the checkout's files.
$sourceCount = 0
foreach ($top in @('server', 'shared', 'bridge', 'claude-plugin', 'assets', 'scripts', 'src')) {
  foreach ($rel in (Get-Files (Join-Path $StageDir $top))) {
    $sourceCount++
    $staged = Join-Path (Join-Path $StageDir $top) $rel
    $original = Join-Path (Join-Path $Root $top) $rel
    if (-not (Test-Path -LiteralPath $original -PathType Leaf)) { $problems.Add("not in the checkout: $top\$rel"); continue }
    if ((Get-Hash $staged) -ne (Get-Hash $original)) { $problems.Add("differs from the checkout: $top\$rel") }
  }
}
foreach ($name in @('package.json', 'LICENSE', 'README.md', 'SECURITY.md')) {
  $sourceCount++
  $staged = Join-Path $StageDir $name
  if (-not (Test-Path -LiteralPath $staged)) { $problems.Add("missing: $name"); continue }
  if ((Get-Hash $staged) -ne (Get-Hash (Join-Path $Root $name))) { $problems.Add("differs from the checkout: $name") }
}
Write-Host ("  Compared $sourceCount source, script and asset files")

# 3. node_modules: what a fresh install of the lockfile's production packages gives (no install scripts).
$fresh = Join-Path ([IO.Path]::GetTempPath()) ('abm-verify-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $fresh | Out-Null
try {
  Copy-Item -LiteralPath (Join-Path $Root 'package.json') -Destination $fresh
  Copy-Item -LiteralPath (Join-Path $Root 'package-lock.json') -Destination $fresh
  Push-Location -LiteralPath $fresh
  try {
    & npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline --loglevel error
    if ($LASTEXITCODE -ne 0) { throw 'npm ci failed' }
  } finally {
    Pop-Location
  }
  # stage-release.ps1 removes source maps from the staged packages.
  $want = @{}
  foreach ($rel in (Get-Files (Join-Path $fresh 'node_modules'))) {
    if ($rel -like '*.map' -or $rel -eq '.package-lock.json') { continue }
    $want[$rel.ToLowerInvariant()] = $rel
  }
  $stagedModules = Get-Files (Join-Path $StageDir 'node_modules') | Where-Object { $_ -ne '.package-lock.json' }
  foreach ($rel in $stagedModules) {
    $key = $rel.ToLowerInvariant()
    if (-not $want.ContainsKey($key)) { $problems.Add("node_modules has a file a fresh install doesn't: $rel"); continue }
    if ((Get-Hash (Join-Path (Join-Path $StageDir 'node_modules') $rel)) -ne (Get-Hash (Join-Path (Join-Path $fresh 'node_modules') $want[$key]))) {
      $problems.Add("node_modules file differs from a fresh install: $rel")
    }
    $want.Remove($key)
  }
  foreach ($missing in $want.Values) { $problems.Add("node_modules is missing: $missing") }
  Write-Host ("  Compared $(@($stagedModules).Count) files in node_modules with a fresh install")
} catch {
  $problems.Add('could not check node_modules: ' + $_.Exception.Message)
} finally {
  Remove-Item -LiteralPath $fresh -Recurse -Force -ErrorAction SilentlyContinue
}

# 4. The bundled Node.js runtime: signed by the OpenJS Foundation.
$nodeExe = Join-Path $StageDir 'node\node.exe'
if (-not (Test-Path -LiteralPath $nodeExe)) {
  $problems.Add('missing: node\node.exe')
} else {
  $sig = Get-AuthenticodeSignature -FilePath $nodeExe
  $subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { '' }
  if ($sig.Status -ne 'Valid' -or $subject -notmatch '(^|,\s*)CN=OpenJS Foundation(,|$)') {
    $problems.Add("node\node.exe signature is '$($sig.Status)' by '$subject', expected Valid by the OpenJS Foundation")
  } else {
    Write-Host ("  node\node.exe: signed by the OpenJS Foundation, SHA-256 " + (Get-Hash $nodeExe).ToLowerInvariant())
  }
}

if ($problems.Count -gt 0) {
  Write-Host ''
  Write-Host '  The staged app does not match this checkout:' -ForegroundColor Red
  $problems | Select-Object -First 50 | ForEach-Object { Write-Host ('    ' + $_) -ForegroundColor Red }
  if ($problems.Count -gt 50) { Write-Host ("    ...and $($problems.Count - 50) more") -ForegroundColor Red }
  exit 1
}

# 5. The tray host: built here, from the checkout, replacing the staged copy.
if (-not $KeepTrayHost) {
  & (Join-Path $PSScriptRoot 'Build-TrayHost.ps1') -Root $Root -OutFile (Join-Path $StageDir 'AIBucketMonitor.exe')
  Write-Host '  AIBucketMonitor.exe: compiled again from desktop\ in this checkout'
}

Write-Host '  The staged app matches this checkout.' -ForegroundColor Green
exit 0

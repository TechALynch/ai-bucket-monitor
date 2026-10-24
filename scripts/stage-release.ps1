<#
  Builds the clean, self-contained program folder that the installer packages: release\stage\

  It contains only what a running copy needs: the server, the built dashboard, the production
  node_modules, the PowerShell launcher scripts, a copy of the Node.js runtime and the compiled tray
  host (AIBucketMonitor.exe). No sources of the dashboard, tests, source maps, git data or personal
  files are copied, and the finished folder is checked for them before the script ends.

  Usage:  .\scripts\stage-release.ps1 [-StageDir <folder under release\>] [-SkipTypecheck] [-PrebuiltDist <folder>]
          npm run package:stage

  -SkipTypecheck   skip "npm run typecheck" (the Vite build still runs). Not for release builds.
  -PrebuiltDist    copy an already built dashboard (the output of "vite build") instead of building one.

  Needs on this PC: Node.js 24.7+ on the PATH (its node.exe is copied into the package), npm, and
  the .NET Framework C# compiler that ships with Windows. Nothing is downloaded except what
  "npm ci" fetches for the production dependencies already named in package-lock.json.

  Environment (optional):
    ABM_NODE_LICENSE   path to the official Node.js LICENSE file for the node.exe being packaged
    ABM_RELEASE_DIR    build output folder (default: release\ in the source folder); must be new or empty
#>
[CmdletBinding()]
param(
  [string]$StageDir = '',
  # Skip "npm run typecheck" (the Vite build still runs). A release build should not skip it.
  [switch]$SkipTypecheck,
  # Use this already built dashboard folder instead of running the Vite build.
  [string]$PrebuiltDist = ''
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
function Invoke-Checked([string]$What, [scriptblock]$Command) {
  & $Command
  if ($LASTEXITCODE -ne 0) { Stop-Build ($What + ' failed (exit code ' + $LASTEXITCODE + ').') }
}

# Build output goes to release\ in the source folder, or to ABM_RELEASE_DIR (for example when the source
# folder is synced to a cloud drive and a hundred megabytes of binaries should stay out of it). A custom
# folder must be new, empty, or one this script created earlier (it is marked with .abm-release), because
# the stage folder inside it is deleted and recreated on every run.
$ReleaseDir = if ($env:ABM_RELEASE_DIR) { [IO.Path]::GetFullPath($env:ABM_RELEASE_DIR) } else { Join-Path $Root 'release' }
$ReleaseMarker = Join-Path $ReleaseDir '.abm-release'
if ($env:ABM_RELEASE_DIR -and (Test-Path -LiteralPath $ReleaseDir) -and -not (Test-Path -LiteralPath $ReleaseMarker) -and
    (Get-ChildItem -LiteralPath $ReleaseDir -Force | Select-Object -First 1)) {
  Stop-Build ('ABM_RELEASE_DIR (' + $ReleaseDir + ') is not empty and was not created by this script. Use a new or empty folder.')
}
New-Item -ItemType Directory -Force -Path $ReleaseDir | Out-Null
if (-not (Test-Path -LiteralPath $ReleaseMarker)) {
  [IO.File]::WriteAllText($ReleaseMarker, ('Build output of scripts\stage-release.ps1 and scripts\build-installer.ps1. Safe to delete.' + "`r`n"))
}
if (-not $StageDir) { $StageDir = Join-Path $ReleaseDir 'stage' }
$StageDir = [IO.Path]::GetFullPath($StageDir)
$BuildDir = Join-Path $ReleaseDir 'build'

# The stage folder is deleted and recreated. Only ever do that inside release\ (or to an empty/new folder).
$insideRelease = $StageDir.StartsWith(($ReleaseDir.TrimEnd('\') + '\'), [StringComparison]::OrdinalIgnoreCase)
if (-not $insideRelease -and (Test-Path -LiteralPath $StageDir) -and (Get-ChildItem -LiteralPath $StageDir -Force | Select-Object -First 1)) {
  Stop-Build ('Refusing to empty ' + $StageDir + ': a stage folder must be under ' + $ReleaseDir + ' (or not exist yet).')
}

Write-Host ''
Write-Host '  AI Bucket Monitor - stage release' -ForegroundColor White
Write-Host '  ---------------------------------'

# ---- 1. Version -------------------------------------------------------------------------------
$pkg = Get-Content -LiteralPath (Join-Path $Root 'package.json') -Raw | ConvertFrom-Json
$Version = [string]$pkg.version
$vm = [regex]::Match($Version, '^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$')
if (-not $vm.Success) { Stop-Build ('package.json version "' + $Version + '" is not MAJOR.MINOR.PATCH.') }
$FourPartVersion = $vm.Groups[1].Value + '.' + $vm.Groups[2].Value + '.' + $vm.Groups[3].Value + '.0'
Write-Step ('Version ' + $Version)

# ---- 2. Node.js runtime to ship ---------------------------------------------------------------
$nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCmd) { Stop-Build 'Node.js was not found on the PATH. Install Node.js 24 (LTS) from https://nodejs.org first.' }
$NodeExe = $nodeCmd.Source
if ([IO.Path]::GetExtension($NodeExe) -ne '.exe') { Stop-Build ('"node" resolves to ' + $NodeExe + ', which is not a node.exe.') }
$NodeVersion = (& $NodeExe -p 'process.versions.node').Trim()
$NodeArch = (& $NodeExe -p 'process.arch').Trim()
if ([version]$NodeVersion -lt [version]'24.7.0') { Stop-Build ('Node.js ' + $NodeVersion + ' is too old: AI Bucket Monitor needs 24.7 or newer.') }
Write-Ok ('Node.js ' + $NodeVersion + ' (' + $NodeArch + ') from ' + (Split-Path -Parent $NodeExe))

# ---- 3. C# compiler ---------------------------------------------------------------------------
$Csc = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $Csc)) { $Csc = Join-Path $env:windir 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path -LiteralPath $Csc)) { Stop-Build 'The .NET Framework C# compiler (csc.exe) was not found under the Windows folder.' }

# ---- 4. Clean stage -----------------------------------------------------------------------------
Write-Step ('Preparing ' + $StageDir)
if (Test-Path -LiteralPath $StageDir) { Remove-Item -LiteralPath $StageDir -Recurse -Force }
if (Test-Path -LiteralPath $BuildDir) { Remove-Item -LiteralPath $BuildDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null
New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null

# ---- 5. Dashboard build (straight into the stage, so the working tree's dist\ is never touched) --
if ($PrebuiltDist) {
  if (-not (Test-Path -LiteralPath (Join-Path $PrebuiltDist 'index.html'))) { Stop-Build ('-PrebuiltDist ' + $PrebuiltDist + ' has no index.html.') }
  Write-Warn ('Using the prebuilt dashboard in ' + $PrebuiltDist + ' (no type check, no Vite build).')
  Copy-Item -LiteralPath $PrebuiltDist -Destination (Join-Path $StageDir 'dist') -Recurse -Force
} else {
  if (-not $SkipTypecheck) {
    Write-Step 'Type-checking'
    Invoke-Checked 'The type check' { & npm run typecheck --silent }
  } else {
    Write-Warn 'Skipping the type check (-SkipTypecheck). Do not ship a build made this way.'
  }
  Write-Step 'Building the dashboard'
  # --no: use the locked vite in node_modules, never download one.
  Invoke-Checked 'The dashboard build' { & npx --no -- vite build --outDir (Join-Path $StageDir 'dist') --emptyOutDir --logLevel warn }
}

# ---- 6. Copy the files the app needs -------------------------------------------------------------
function Copy-Tree {
  param(
    [string]$From, [string]$To,
    [string[]]$ExcludeFiles = @(),
    [string[]]$ExcludeDirs = @()
  )
  $From = (Resolve-Path -LiteralPath $From).Path.TrimEnd('\')
  foreach ($file in (Get-ChildItem -LiteralPath $From -Recurse -Force -File)) {
    $rel = $file.FullName.Substring($From.Length).TrimStart('\')
    $segments = $rel.Split('\')
    $skip = $false
    for ($i = 0; $i -lt $segments.Length - 1; $i++) {
      if ($ExcludeDirs -contains $segments[$i]) { $skip = $true; break }
    }
    if (-not $skip) {
      foreach ($pattern in $ExcludeFiles) { if ($file.Name -like $pattern) { $skip = $true; break } }
    }
    if ($skip) { continue }
    $dest = Join-Path $To $rel
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
    Copy-Item -LiteralPath $file.FullName -Destination $dest -Force
  }
}

Write-Step 'Copying the server, scripts and assets'
$testPatterns = @('*.test.*', '*.spec.*', '*.map', '*.log', '*.db', '*.db-shm', '*.db-wal', '*.tsbuildinfo')
Copy-Tree -From (Join-Path $Root 'server') -To (Join-Path $StageDir 'server') -ExcludeFiles $testPatterns
Copy-Tree -From (Join-Path $Root 'shared') -To (Join-Path $StageDir 'shared') -ExcludeFiles $testPatterns
Copy-Tree -From (Join-Path $Root 'bridge') -To (Join-Path $StageDir 'bridge') -ExcludeFiles $testPatterns
Copy-Tree -From (Join-Path $Root 'claude-plugin') -To (Join-Path $StageDir 'claude-plugin') -ExcludeFiles $testPatterns
Copy-Tree -From (Join-Path $Root 'assets') -To (Join-Path $StageDir 'assets') -ExcludeFiles $testPatterns
Get-ChildItem -LiteralPath (Join-Path $StageDir 'dist') -Recurse -Force -File -Filter '*.map' -ErrorAction SilentlyContinue | Remove-Item -Force

# Source files outside server\ and shared\ that the server code imports (the /aiusage command shares
# src\lib\format.ts with the dashboard). They are found from the imports themselves, so a new
# dependency of that kind is picked up without editing this script.
$SrcFilesStaged = New-Object System.Collections.Generic.List[string]
$importRegex = [regex]'(?m)(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)[''"](\.{1,2}/[^''"]+)[''"]'
$rootPrefix = $Root.TrimEnd('\') + '\'
$pending = New-Object 'System.Collections.Generic.Queue[string]'
foreach ($top in @('server', 'shared', 'bridge')) {
  foreach ($f in (Get-ChildItem -LiteralPath (Join-Path $StageDir $top) -Recurse -File -Include '*.ts', '*.tsx', '*.mjs', '*.js')) {
    $pending.Enqueue((Join-Path $Root $f.FullName.Substring($StageDir.TrimEnd('\').Length + 1)))
  }
}
$visited = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
while ($pending.Count -gt 0) {
  $sourceFile = $pending.Dequeue()
  if (-not $visited.Add($sourceFile)) { continue }
  if (-not (Test-Path -LiteralPath $sourceFile)) { continue }
  $text = [IO.File]::ReadAllText($sourceFile)
  foreach ($m in $importRegex.Matches($text)) {
    $spec = $m.Groups[1].Value
    $base = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $sourceFile) $spec.Replace('/', '\')))
    $target = $null
    foreach ($candidate in @($base, ($base + '.ts'), ($base + '.tsx'), ($base + '.mjs'), ($base + '.js'), (Join-Path $base 'index.ts'))) {
      if (Test-Path -LiteralPath $candidate -PathType Leaf) { $target = $candidate; break }
    }
    if (-not $target) { continue }
    if (-not $target.StartsWith($rootPrefix, [StringComparison]::OrdinalIgnoreCase)) { continue }
    $rel = $target.Substring($rootPrefix.Length)
    $relTop = $rel.Split('\')[0]
    if ($relTop -eq 'src') {
      $dest = Join-Path $StageDir $rel
      if (-not (Test-Path -LiteralPath $dest)) {
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        Copy-Item -LiteralPath $target -Destination $dest -Force
        $SrcFilesStaged.Add($rel)
      }
    }
    if (@('src', 'server', 'shared', 'bridge') -contains $relTop) { $pending.Enqueue($target) }
  }
}
if ($SrcFilesStaged.Count -gt 0) { Write-Ok ('Also staged ' + ($SrcFilesStaged -join ', ') + ' (imported by the server code)') }

# Only the launcher scripts the installed app uses. Create-DesktopShortcut.ps1 and launch-hidden.vbs
# belong to a source checkout: the installer makes the shortcuts, and leaving the first one out also
# means the launcher can never re-point a desktop icon that this install did not create.
$scriptsOut = Join-Path $StageDir 'scripts'
New-Item -ItemType Directory -Force -Path $scriptsOut | Out-Null
foreach ($name in @('Start-AIBucketMonitor.ps1', 'Stop-AIBucketMonitor.ps1', 'ServerProcess.ps1', 'Reset-AdminPassword.ps1')) {
  $src = Join-Path (Join-Path $Root 'scripts') $name
  if (-not (Test-Path -LiteralPath $src)) { Stop-Build ('scripts\' + $name + ' is missing from the source tree.') }
  Copy-Item -LiteralPath $src -Destination (Join-Path $scriptsOut $name) -Force
}

foreach ($name in @('package.json', 'package-lock.json', 'LICENSE', 'README.md', 'SECURITY.md')) {
  Copy-Item -LiteralPath (Join-Path $Root $name) -Destination (Join-Path $StageDir $name) -Force
}

# ---- 7. Production node_modules -------------------------------------------------------------------
Write-Step 'Installing production dependencies (npm ci --omit=dev)'
Push-Location -LiteralPath $StageDir
try {
  Invoke-Checked 'npm ci' { & npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefer-offline --loglevel error }
} finally {
  Pop-Location
}
Remove-Item -LiteralPath (Join-Path $StageDir 'package-lock.json') -Force -ErrorAction SilentlyContinue
# Debugging aids some packages ship; not needed at run time.
Get-ChildItem -LiteralPath (Join-Path $StageDir 'node_modules') -Recurse -Force -File -Filter '*.map' -ErrorAction SilentlyContinue |
  Remove-Item -Force

# ---- 8. Node.js runtime and its license ----------------------------------------------------------
Write-Step 'Copying the Node.js runtime'
$nodeOut = Join-Path $StageDir 'node'
New-Item -ItemType Directory -Force -Path $nodeOut | Out-Null
Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $nodeOut 'node.exe') -Force

$licenseSource = $null
$licenseCandidates = @()
if ($env:ABM_NODE_LICENSE) { $licenseCandidates += $env:ABM_NODE_LICENSE }
$licenseCandidates += (Join-Path (Split-Path -Parent $NodeExe) 'LICENSE')
$repoLicense = Join-Path $Root 'desktop\node-LICENSE.txt'
$licenseCandidates += $repoLicense
foreach ($candidate in $licenseCandidates) {
  if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) { $licenseSource = $candidate; break }
}
# The copy kept in the repository is for one Node.js version (desktop\node-LICENSE.version). Each
# release's LICENSE lists the components built into that release, so it must match the bundled runtime.
if ($licenseSource -and ([IO.Path]::GetFullPath($licenseSource) -eq [IO.Path]::GetFullPath($repoLicense))) {
  $versionFile = Join-Path $Root 'desktop\node-LICENSE.version'
  $licenseVersion = if (Test-Path -LiteralPath $versionFile) { (Get-Content -LiteralPath $versionFile -Raw).Trim() } else { '' }
  if ($licenseVersion -ne $NodeVersion) {
    $mismatch = 'desktop\node-LICENSE.txt is the LICENSE of Node.js ' + $(if ($licenseVersion) { $licenseVersion } else { '(unknown version)' }) + ', but the runtime being bundled is ' + $NodeVersion + '.'
    if ($env:ABM_STRICT_NODE_LICENSE -eq '1') { Stop-Build ($mismatch + ' Put the LICENSE of Node.js ' + $NodeVersion + ' there (and its version in desktop\node-LICENSE.version).') }
    Write-Warn ($mismatch + ' Replace it (and desktop\node-LICENSE.version) before a public release.')
  }
}
$nodeLicenseOut = Join-Path $StageDir 'node-LICENSE.txt'
if ($licenseSource) {
  Copy-Item -LiteralPath $licenseSource -Destination $nodeLicenseOut -Force
  Write-Ok ('Node.js license text: ' + $licenseSource)
} else {
  $notice = @(
    'Node.js',
    '=======',
    '',
    'This program folder includes node.exe, the Node.js runtime (version ' + $NodeVersion + '), which runs',
    'AI Bucket Monitor''s local server.',
    '',
    'Node.js is copyright Node.js contributors and the OpenJS Foundation and is released under the',
    'MIT License. The full license text, including the licenses of the third-party components that are',
    'built into Node.js (V8, OpenSSL, ICU, zlib and others), is published with each Node.js release:',
    '',
    '  https://github.com/nodejs/node/blob/v' + $NodeVersion + '/LICENSE',
    '  https://nodejs.org/en/about/previous-releases',
    ''
  )
  [IO.File]::WriteAllText($nodeLicenseOut, ($notice -join "`r`n"), (New-Object Text.UTF8Encoding($false)))
  Write-Warn 'The official Node.js LICENSE file was not found next to node.exe, so node-LICENSE.txt is only a pointer to it.'
  Write-Warn 'Before a public release, put the official LICENSE for this exact Node.js version at desktop\node-LICENSE.txt'
  Write-Warn '(or set ABM_NODE_LICENSE to its path) and run this script again.'
}

# ---- 9. Third-party notices for what the dashboard bundles ----------------------------------------
Write-Step 'Writing third-party notices'
function Get-PackageJson([string]$Name) {
  $p = Join-Path (Join-Path $Root 'node_modules') ($Name.Replace('/', '\') + '\package.json')
  if (Test-Path -LiteralPath $p) { return (Get-Content -LiteralPath $p -Raw | ConvertFrom-Json) }
  return $null
}
# The packages Vite bundles into dist\ are devDependencies of the project, so they are not in the
# production node_modules; their licenses still have to travel with the bundle.
# tailwindcss is listed because its base styles are compiled into the dashboard's CSS.
$bundledRoots = @('react', 'react-dom', 'lucide-react', 'radix-ui', '@fontsource-variable/archivo', 'simple-icons', 'tailwindcss')
$seen = New-Object 'System.Collections.Generic.HashSet[string]'
$queue = New-Object 'System.Collections.Generic.Queue[string]'
# Packages listed without any license text; the verification step below refuses the stage for them.
$missingLicenseText = New-Object 'System.Collections.Generic.List[string]'
foreach ($r in $bundledRoots) { $queue.Enqueue($r) }
$notices = New-Object System.Text.StringBuilder
[void]$notices.AppendLine('THIRD-PARTY NOTICES')
[void]$notices.AppendLine('===================')
[void]$notices.AppendLine('')
[void]$notices.AppendLine('AI Bucket Monitor''s dashboard is built with the open-source packages below. Their license')
[void]$notices.AppendLine('texts are reproduced as published by each package. The server''s runtime packages keep their')
[void]$notices.AppendLine('own license files inside node_modules\, and Node.js''s license is in node-LICENSE.txt.')
[void]$notices.AppendLine('')
$count = 0
while ($queue.Count -gt 0) {
  $name = $queue.Dequeue()
  if (-not $seen.Add($name)) { continue }
  $info = Get-PackageJson $name
  if (-not $info) { continue }
  foreach ($dep in @($info.dependencies.PSObject.Properties.Name)) { if ($dep) { $queue.Enqueue($dep) } }
  foreach ($dep in @($info.peerDependencies.PSObject.Properties.Name)) { if ($dep) { $queue.Enqueue($dep) } }
  $dir = Join-Path (Join-Path $Root 'node_modules') $name.Replace('/', '\')
  $licenseFile = Get-ChildItem -LiteralPath $dir -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^(LICEN[CS]E|COPYING)(\.|$)' } | Select-Object -First 1
  $licenseId = ''
  if ($info.license) { $licenseId = [string]$info.license }
  [void]$notices.AppendLine('------------------------------------------------------------------------')
  [void]$notices.AppendLine(($name + ' ' + $info.version + '  (' + $licenseId + ')'))
  [void]$notices.AppendLine('------------------------------------------------------------------------')
  # Packages that publish no license file to npm: the text from their upstream repository.
  $upstreamLicense = Join-Path $Root ('assets\licenses\' + $name.Replace('/', '-').TrimStart('@') + '-LICENSE.txt')
  if ($licenseFile) {
    [void]$notices.AppendLine((Get-Content -LiteralPath $licenseFile.FullName -Raw).TrimEnd())
  } elseif (Test-Path -LiteralPath $upstreamLicense) {
    [void]$notices.AppendLine('(No license file is published with this package on npm; this is the license from its upstream repository.)')
    [void]$notices.AppendLine((Get-Content -LiteralPath $upstreamLicense -Raw).TrimEnd())
  } else {
    [void]$notices.AppendLine('License: ' + $licenseId + ' (no license file is published with this package)')
    $missingLicenseText.Add($name + ' ' + $info.version)
  }
  [void]$notices.AppendLine('')
  $count++
}
# The Grok mark's path data is copied from LobeHub's icon set (not an npm dependency), so its license is added by hand.
[void]$notices.AppendLine('------------------------------------------------------------------------')
[void]$notices.AppendLine('lobe-icons (Grok mark path data, github.com/lobehub/lobe-icons)  (MIT)')
[void]$notices.AppendLine('------------------------------------------------------------------------')
[void]$notices.AppendLine((Get-Content -LiteralPath (Join-Path $Root 'assets\licenses\lobe-icons-LICENSE.txt') -Raw).TrimEnd())
[void]$notices.AppendLine('')
$count++
$noticesOut = Join-Path $StageDir 'THIRD-PARTY-NOTICES.txt'
[IO.File]::WriteAllText($noticesOut, ($notices.ToString() -replace "`r?`n", "`r`n"), (New-Object Text.UTF8Encoding($false)))
Write-Ok ($count.ToString() + ' packages listed')

# ---- 10. Tray host --------------------------------------------------------------------------------
Write-Step 'Compiling AIBucketMonitor.exe'
# The same script the release workflow's signing job uses to build its own copy from the source.
$exeOut = Join-Path $StageDir 'AIBucketMonitor.exe'
try {
  & (Join-Path $PSScriptRoot 'Build-TrayHost.ps1') -Root $Root -OutFile $exeOut
} catch {
  Stop-Build $_.Exception.Message
}
Write-Ok ('AIBucketMonitor.exe ' + (Format-Size (Get-Item -LiteralPath $exeOut).Length))
Remove-Item -LiteralPath $BuildDir -Recurse -Force -ErrorAction SilentlyContinue

# ---- 11. One timestamp for every file --------------------------------------------------------------
# The launcher rebuilds the dashboard when its inputs (shared\, package.json) are newer than
# dist\index.html. Giving every staged file the same time makes that check say "up to date", whatever
# order the files were copied in or how the installer stores their times.
$stamp = [DateTime]::UtcNow
$stamp = New-Object DateTime ($stamp.Year, $stamp.Month, $stamp.Day, $stamp.Hour, $stamp.Minute, ($stamp.Second - ($stamp.Second % 2)), [DateTimeKind]::Utc)
Get-ChildItem -LiteralPath $StageDir -Recurse -Force | ForEach-Object { $_.LastWriteTimeUtc = $stamp }
(Get-Item -LiteralPath $StageDir).LastWriteTimeUtc = $stamp

# ---- 12. Verify the stage -----------------------------------------------------------------------
Write-Step 'Verifying the staged folder'
$problems = New-Object System.Collections.Generic.List[string]
$all = Get-ChildItem -LiteralPath $StageDir -Recurse -Force -File
$stageRoot = $StageDir.TrimEnd('\') + '\'
function Get-Rel([string]$Full) { return $Full.Substring($stageRoot.Length) }

# Required files.
foreach ($req in @('AIBucketMonitor.exe', 'node\node.exe', 'server\index.ts', 'server\app.ts', 'shared\types.ts', 'dist\index.html',
    'bridge\claude-statusline.mjs', 'claude-plugin\.claude-plugin\marketplace.json', 'scripts\Start-AIBucketMonitor.ps1',
    'scripts\Stop-AIBucketMonitor.ps1', 'scripts\ServerProcess.ps1', 'scripts\Reset-AdminPassword.ps1', 'assets\ai-bucket-monitor.ico',
    'package.json', 'LICENSE', 'README.md', 'SECURITY.md', 'node-LICENSE.txt', 'THIRD-PARTY-NOTICES.txt', 'node_modules\hono\package.json')) {
  if (-not (Test-Path -LiteralPath (Join-Path $StageDir $req))) { $problems.Add('missing: ' + $req) }
}

# Files that must never be shipped.
$forbiddenFiles = @('*.map', '*.test.*', '*.spec.*', '*.log', '*.db', '*.db-shm', '*.db-wal', '*.pfx', '*.pass', '*.cer', '*.token',
  'setup-code.txt', '.env', '.env.*', '*.tsbuildinfo', '*.pdb', 'settings.local.json')
$secretFiles = @('*.pfx', '*.pass', '*.cer', '*.token', '*.db', '*.db-shm', '*.db-wal', 'setup-code.txt', '.env', '.env.*', 'settings.local.json')
$forbiddenTopDirs = @('tests', 'e2e', 'public', '.git', '.claude', '.github', 'test-results', 'playwright-report', 'coverage', 'data', 'release', 'desktop', 'installer')
foreach ($f in $all) {
  $rel = Get-Rel $f.FullName
  # Dependencies keep whatever files their authors publish; only secrets-like files are refused there.
  $patterns = if ($rel.StartsWith('node_modules\')) { $secretFiles } else { $forbiddenFiles }
  foreach ($p in $patterns) { if ($f.Name -like $p) { $problems.Add('forbidden file: ' + $rel); break } }
  $top = $rel.Split('\')[0]
  if (($forbiddenTopDirs -contains $top) -and $rel.Contains('\')) { $problems.Add('forbidden folder content: ' + $rel) }
}
foreach ($d in $forbiddenTopDirs) {
  if (Test-Path -LiteralPath (Join-Path $StageDir $d)) { $problems.Add('forbidden folder: ' + $d) }
}
# Anything at the top level of the stage that is not expected. The dashboard's sources stay out; only the
# few files of src\ that the server code imports (found above) may be there.
$expectedTop = @('AIBucketMonitor.exe', 'node', 'server', 'shared', 'dist', 'bridge', 'claude-plugin', 'scripts', 'assets', 'node_modules',
  'package.json', 'LICENSE', 'README.md', 'SECURITY.md', 'node-LICENSE.txt', 'THIRD-PARTY-NOTICES.txt')
if ($SrcFilesStaged.Count -gt 0) { $expectedTop += 'src' }
foreach ($item in (Get-ChildItem -LiteralPath $StageDir -Force)) {
  if ($expectedTop -notcontains $item.Name) { $problems.Add('unexpected top-level item: ' + $item.Name) }
}
foreach ($f in $all) {
  $rel = Get-Rel $f.FullName
  if ($rel.StartsWith('src\') -and ($SrcFilesStaged -notcontains $rel)) { $problems.Add('unexpected source file: ' + $rel) }
}

# Every package in the notices must carry its license text. For a package that publishes no license
# file to npm, add its upstream license as assets\licenses\<name>-LICENSE.txt.
foreach ($pkg in $missingLicenseText) {
  $problems.Add('THIRD-PARTY-NOTICES.txt has no license text for ' + $pkg + ': add its upstream license as assets\licenses\<name>-LICENSE.txt')
}

# Every relative import of the staged code must resolve to a file in the stage.
foreach ($f in $all) {
  $rel = Get-Rel $f.FullName
  $isCode = ($rel -match '^(server|shared|src|bridge)\\') -and ($f.Extension -in @('.ts', '.tsx', '.mjs', '.js'))
  if (-not $isCode) { continue }
  foreach ($m in $importRegex.Matches([IO.File]::ReadAllText($f.FullName))) {
    $base = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $f.FullName) $m.Groups[1].Value.Replace('/', '\')))
    $ok = $false
    foreach ($candidate in @($base, ($base + '.ts'), ($base + '.tsx'), ($base + '.mjs'), ($base + '.js'), (Join-Path $base 'index.ts'))) {
      if (Test-Path -LiteralPath $candidate -PathType Leaf) { $ok = $true; break }
    }
    if (-not $ok) { $problems.Add('import "' + $m.Groups[1].Value + '" in ' + $rel + ' does not resolve inside the stage') }
  }
}

# Every package the staged code imports must be in the staged node_modules (a frontend-only package
# that was moved to devDependencies, imported by the server, would otherwise crash it at start-up).
$bareRegex = [regex]'(?m)(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)[''"]([^./''"][^''"]*)[''"]'
foreach ($f in $all) {
  $rel = Get-Rel $f.FullName
  $isCode = ($rel -match '^(server|shared|src|bridge)\\') -and ($f.Extension -in @('.ts', '.tsx', '.mjs', '.js'))
  if (-not $isCode) { continue }
  foreach ($m in $bareRegex.Matches([IO.File]::ReadAllText($f.FullName))) {
    $spec = $m.Groups[1].Value
    if ($spec.StartsWith('node:')) { continue }
    $parts = $spec.Split('/')
    $pkgName = if ($spec.StartsWith('@') -and $parts.Length -ge 2) { $parts[0] + '/' + $parts[1] } else { $parts[0] }
    # Text inside strings and comments can look like an import; only real package names are checked.
    if ($pkgName -notmatch '^(@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$') { continue }
    if (-not (Test-Path -LiteralPath (Join-Path $StageDir ('node_modules\' + $pkgName.Replace('/', '\') + '\package.json')))) {
      $problems.Add('imports "' + $pkgName + '" (' + $rel + ') which is not in the staged node_modules')
    }
  }
}

# Personal details: this account's profile path, the source folder and the git email (anywhere in the
# stage), and this account's user name as a whole word (in our own files only: a dependency's author
# can share a first name with it).
$needles = New-Object System.Collections.Generic.List[string]
if ($env:USERPROFILE) { $needles.Add($env:USERPROFILE) }
if ($Root) { $needles.Add($Root); $needles.Add($Root.Replace('\', '/')) }
$gitEmail = ''
try { $gitEmail = (& git config user.email 2>$null | Select-Object -First 1) } catch { }
if ($gitEmail) { $needles.Add([string]$gitEmail) }
$userWord = $null
if ($env:USERNAME -and $env:USERNAME.Length -ge 4) {
  $userWord = New-Object System.Text.RegularExpressions.Regex ('(?<![A-Za-z0-9])' + [regex]::Escape($env:USERNAME) + '(?![A-Za-z0-9])'), 'IgnoreCase'
}
$textExt = @('.ts', '.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.ps1', '.html', '.css', '.svg', '.webmanifest', '.cmd', '.yml', '.yaml', '.xml')
foreach ($f in $all) {
  if ($textExt -notcontains $f.Extension.ToLowerInvariant()) { continue }
  if ($f.Length -gt 8MB) { continue }
  $rel = Get-Rel $f.FullName
  $content = [IO.File]::ReadAllText($f.FullName)
  $found = $false
  foreach ($n in $needles) {
    if ($n -and $content.IndexOf($n, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $found = $true; break }
  }
  if (-not $found -and $userWord -and -not $rel.StartsWith('node_modules\') -and $userWord.IsMatch($content)) { $found = $true }
  if ($found) { $problems.Add('personal detail in ' + $rel) }
}
# The compiled host: ASCII and UTF-16 strings.
$exeBytes = [IO.File]::ReadAllBytes($exeOut)
$exeNeedles = New-Object System.Collections.Generic.List[string]
foreach ($n in $needles) { $exeNeedles.Add($n) }
if ($env:USERNAME -and $env:USERNAME.Length -ge 4) { $exeNeedles.Add($env:USERNAME) }
foreach ($n in $exeNeedles) {
  if (-not $n) { continue }
  foreach ($enc in @([Text.Encoding]::ASCII, [Text.Encoding]::Unicode)) {
    $needleBytes = $enc.GetBytes($n)
    $hit = $false
    for ($i = 0; $i -le $exeBytes.Length - $needleBytes.Length; $i++) {
      if ($exeBytes[$i] -ne $needleBytes[0]) { continue }
      $same = $true
      for ($j = 1; $j -lt $needleBytes.Length; $j++) { if ($exeBytes[$i + $j] -ne $needleBytes[$j]) { $same = $false; break } }
      if ($same) { $hit = $true; break }
    }
    if ($hit) { $problems.Add('personal detail in AIBucketMonitor.exe'); break }
  }
}

if ($problems.Count -gt 0) {
  $problems | Sort-Object -Unique | ForEach-Object { Write-Host ('    ' + $_) -ForegroundColor Red }
  Stop-Build 'The staged folder is not clean (see above).'
}
Write-Ok 'no sources, tests, source maps, git data, secrets or personal details found'

# ---- 13. Report ---------------------------------------------------------------------------------
$total = ($all | Measure-Object -Property Length -Sum).Sum
$manifestPath = Join-Path $ReleaseDir 'stage-files.txt'
$lines = $all | Sort-Object FullName | ForEach-Object { ('{0,12}  {1}' -f $_.Length, (Get-Rel $_.FullName)) }
[IO.File]::WriteAllLines($manifestPath, [string[]]$lines)

Write-Host ''
Write-Host ('  Staged ' + $all.Count + ' files, ' + (Format-Size $total) + ' in ' + $StageDir) -ForegroundColor Green
Write-Host '  Largest parts:'
Get-ChildItem -LiteralPath $StageDir -Force | ForEach-Object {
  $size = if ($_.PSIsContainer) { (Get-ChildItem -LiteralPath $_.FullName -Recurse -Force -File | Measure-Object -Property Length -Sum).Sum } else { $_.Length }
  [pscustomobject]@{ Name = $_.Name; Bytes = [long]$size }
} | Sort-Object Bytes -Descending | Select-Object -First 6 | ForEach-Object {
  Write-Host ('    {0,-24} {1,10}' -f $_.Name, (Format-Size $_.Bytes))
}
Write-Host ('  File list: ' + $manifestPath)
Write-Host ''
exit 0

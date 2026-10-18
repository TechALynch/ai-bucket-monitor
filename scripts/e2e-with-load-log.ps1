<#
  Runs the browser tests (npm run test:e2e) while recording how busy the machine is, for CI.
  Copyright (c) 2026 AJACE Holdings LLC. MIT License (see LICENSE).

  A test server that stops answering for seconds was found to get no processor time at all while
  the machine's two processors were full. This keeps, next to the test servers' own logs in
  test-results\servers\:
    runner-load.csv       once a second: CPU, threads waiting for a CPU, free memory, paging and
                          disk latency (typeperf, part of Windows)
    runner-processes.log  every 2 seconds: the processes that used the most CPU in that time

  Usage:  .\scripts\e2e-with-load-log.ps1      The exit code is the tests' own.
  Not part of the app: the release (scripts\stage-release.ps1) copies only the launcher scripts.
#>
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
# Playwright empties test-results\ when it starts, so the samples are written elsewhere and moved in.
$work = Join-Path ([IO.Path]::GetTempPath()) "abm-e2e-load-$PID"
New-Item -ItemType Directory -Force -Path $work | Out-Null
$loadCsv = Join-Path $work 'runner-load.csv'
$procLog = Join-Path $work 'runner-processes.log'

$os = Get-CimInstance Win32_OperatingSystem
$defender = try { $s = Get-MpComputerStatus -ErrorAction Stop; "real-time protection $(if ($s.RealTimeProtectionEnabled) { 'on' } else { 'off' })" } catch { 'status unavailable' }
Write-Host ("Runner: {0} logical processors, {1:N1} GB memory, TEMP = {2}, Microsoft Defender {3}" -f [Environment]::ProcessorCount, ($os.TotalVisibleMemorySize / 1MB), $env:TEMP, $defender)

$counters = @(
  '\Processor(_Total)\% Processor Time', '\System\Processor Queue Length',
  '\Memory\Available MBytes', '\Memory\Pages Input/sec', '\Memory\Committed Bytes',
  '\PhysicalDisk(_Total)\Avg. Disk sec/Transfer', '\PhysicalDisk(_Total)\Current Disk Queue Length'
)
$typeperfArgs = @($counters | ForEach-Object { '"' + $_ + '"' }) + @('-si', '1', '-f', 'CSV', '-o', ('"' + $loadCsv + '"'), '-y')
# No console window of its own: on the runner that would be a Windows Terminal, which cost 7% of the
# CPU in the first run with this script.
$typeperf = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\typeperf.exe') -ArgumentList $typeperfArgs -PassThru -NoNewWindow `
  -RedirectStandardOutput (Join-Path $work 'typeperf.out') -RedirectStandardError (Join-Path $work 'typeperf.err')

# CPU time per process between two looks (milliseconds used in those 2 seconds). Processes this
# account can't read are left out.
$top = Start-Job -ArgumentList $procLog -ScriptBlock {
  param($out)
  $before = @{}
  while ($true) {
    $now = @{}
    foreach ($p in Get-Process) {
      try { $now[$p.Id] = @($p.ProcessName, $p.TotalProcessorTime.TotalMilliseconds) } catch { }
    }
    $used = foreach ($id in $now.Keys) {
      if ($before.ContainsKey($id) -and $now[$id][1] -ne $null) {
        [pscustomobject]@{ Name = '{0}:{1}' -f $now[$id][0], $id; Ms = $now[$id][1] - $before[$id][1] }
      }
    }
    $line = ($used | Sort-Object Ms -Descending | Select-Object -First 8 | ForEach-Object { '{0} {1:N0}' -f $_.Name, $_.Ms }) -join ', '
    Add-Content -LiteralPath $out -Value ('{0:yyyy-MM-ddTHH:mm:ssZ} {1}' -f (Get-Date).ToUniversalTime(), $line)
    $before = $now
    Start-Sleep -Seconds 2
  }
}

$code = 1
# npm and Node write warnings to stderr; the tests' exit code is what counts.
$ErrorActionPreference = 'Continue'
try {
  Push-Location $Root
  npm run test:e2e
  $code = $LASTEXITCODE
} finally {
  Pop-Location
  Stop-Job $top -ErrorAction SilentlyContinue
  Remove-Job $top -Force -ErrorAction SilentlyContinue
  Stop-Process -Id $typeperf.Id -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 500
  $dest = Join-Path $Root 'test-results\servers'
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  foreach ($f in @($loadCsv, $procLog)) {
    if (Test-Path -LiteralPath $f) { Move-Item -LiteralPath $f -Destination $dest -Force }
  }
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
exit $code

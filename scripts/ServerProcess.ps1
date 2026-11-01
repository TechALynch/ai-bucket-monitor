<#
  Shared by Start-AIBucketMonitor.ps1 and Stop-AIBucketMonitor.ps1: recognising this app's own
  server process, so the scripts never end anything else.
#>

$script:AppFolder = Split-Path -Parent $PSScriptRoot
$script:ServerScript = Join-Path $script:AppFolder 'server\index.ts'

# The data folder as the tray and the server work it out: a relative ABM_DATA_DIR is in the program
# folder, wherever a script happens to be running from.
function Get-DataFolder {
  if (-not $env:ABM_DATA_DIR) { return Join-Path $env:LOCALAPPDATA 'AIBucketMonitor' }
  return [IO.Path]::GetFullPath([IO.Path]::Combine($script:AppFolder, $env:ABM_DATA_DIR))
}

# node.exe, owned by this Windows account, running this app folder's server: started with the full
# path to server\index.ts (current launcher), or exactly as older launchers started it.
function Test-IsOurServerProcess($Process) {
  if (-not $Process -or $Process.Name -ne 'node.exe') { return $false }
  try {
    $owner = Invoke-CimMethod -InputObject $Process -MethodName GetOwner -ErrorAction Stop
  } catch {
    return $false
  }
  if ("$($owner.Domain)\$($owner.User)" -ne [Security.Principal.WindowsIdentity]::GetCurrent().Name) { return $false }
  $cmd = [string]$Process.CommandLine
  if ($cmd.IndexOf($script:ServerScript, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
  return ($cmd -match '--disable-warning=ExperimentalWarning\s+server[\\/]index\.ts\s*$')
}

function Test-AnswersAsApp([int]$OnPort) {
  try {
    $r = Invoke-RestMethod -Uri "http://127.0.0.1:$OnPort/api/health" -TimeoutSec 3 -UseBasicParsing
    return ($r.app -eq 'ai-bucket-monitor')
  } catch {
    return $false
  }
}

# The process listening on the port, if it is this app's server and answers as AI Bucket Monitor.
function Get-OurServerOnPort([int]$OnPort) {
  try {
    $conn = Get-NetTCPConnection -State Listen -LocalPort $OnPort -ErrorAction Stop | Select-Object -First 1
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)" -ErrorAction Stop
    if (-not (Test-IsOurServerProcess $p)) { return $null }
    if (-not (Test-AnswersAsApp $OnPort)) { return $null }
    return [int]$p.ProcessId
  } catch {
    return $null
  }
}

# The process ID in a pid file, or $null when the file is missing, empty or not a number.
function Read-PidFile([string]$File) {
  try {
    $text = Get-Content -LiteralPath $File -Raw -ErrorAction Stop
    if ($text -match '^\s*(\d+)\s*$') { return [int]$Matches[1] }
  } catch { }
  return $null
}

# The recorded process, if it is this app's server and not a later process that reused the ID
# (a reused ID belongs to a process started after the pid file was written).
function Get-RecordedServer([string]$PidFile) {
  $id = Read-PidFile $PidFile
  if (-not $id) { return $null }
  try {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction Stop
    if (-not (Test-IsOurServerProcess $p)) { return $null }
    $written = (Get-Item -LiteralPath $PidFile -ErrorAction Stop).LastWriteTime
    if ($p.CreationDate -gt $written.AddSeconds(5)) { return $null }
    return $id
  } catch {
    return $null
  }
}

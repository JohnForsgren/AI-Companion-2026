<#
AI Companion sleep/wake helper (Windows). Owner-run; agents cannot run this (their shell is a Linux VM).

What it does
  For each scheduled Claude build session time it registers a Windows task that:
    1. WAKES the PC a few minutes before the session (wake timer),
    2. keeps it awake for -AwakeMinutes (default 120) so the Claude desktop app can serve the session,
    3. then puts the PC to SLEEP again, unless someone used the keyboard/mouse in the last 10 minutes.
  Nothing else on the PC is changed, except that -Install enables "Allow wake timers" for the current power plan.

Usage (PowerShell, from this folder):
  powershell -ExecutionPolicy Bypass -File .\AICompanion-SleepWake.ps1 -Test        # short real test: sleep in ~1 min, wake ~3 min later
  powershell -ExecutionPolicy Bypass -File .\AICompanion-SleepWake.ps1 -Status      # show tasks + log
  powershell -ExecutionPolicy Bypass -File .\AICompanion-SleepWake.ps1 -Install     # register the recurring wake/sleep tasks
  powershell -ExecutionPolicy Bypass -File .\AICompanion-SleepWake.ps1 -Uninstall   # remove everything
Log: %LOCALAPPDATA%\AICompanion\sleepwake.log
#>
[CmdletBinding()]
param(
  [switch]$Install, [switch]$Uninstall, [switch]$Test, [switch]$Status,
  [switch]$Hold, [int]$Minutes = 0, [switch]$NoSleep,
  # Claude session start times (local time). Must match the Claude scheduled task.
  [string[]]$Times = @('04:47','09:47','14:47','19:47','23:47'),
  [int]$LeadMinutes = 4,
  [int]$AwakeMinutes = 120,
  [datetime]$Until = '2026-12-10T23:00:00'
)

$ErrorActionPreference = 'Stop'
$TaskFolder = '\AICompanion\'
$LogDir = Join-Path $env:LOCALAPPDATA 'AICompanion'
$Log = Join-Path $LogDir 'sleepwake.log'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
function Write-Log([string]$m) { $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"; Add-Content -Path $Log -Value $line; Write-Host $line }

Add-Type -Namespace AIC -Name Native -MemberDefinition @'
[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);
[DllImport("powrprof.dll", SetLastError=true)] public static extern bool SetSuspendState(bool hibernate, bool forceCritical, bool disableWakeEvent);
[StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
public static uint IdleMs() { var i = new LASTINPUTINFO(); i.cbSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf(i); GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.dwTime; }
'@

function Invoke-HoldThenSleep([int]$mins, [bool]$sleepAfter) {
  $end = (Get-Date).AddMinutes($mins)
  Write-Log "Awake hold started; keeping the PC awake until $($end.ToString('HH:mm'))."
  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED: block idle sleep while this process runs.
  [void][AIC.Native]::SetThreadExecutionState([uint32]2147483649)
  $claude = Get-Process -Name 'claude' -ErrorAction SilentlyContinue
  if (-not $claude) { Write-Log 'WARNING: Claude desktop app is not running. The scheduled Claude session cannot reach this PC without it.' }
  while ((Get-Date) -lt $end) { Start-Sleep -Seconds 30 }
  [void][AIC.Native]::SetThreadExecutionState([uint32]2147483648)
  if (-not $sleepAfter) { Write-Log 'Hold finished; not sleeping (NoSleep).'; return }
  $idleMin = [math]::Round([AIC.Native]::IdleMs() / 60000, 1)
  if ($idleMin -lt 10) { Write-Log "Hold finished; NOT sleeping because the PC was used $idleMin min ago."; return }
  Write-Log "Hold finished; PC idle for $idleMin min, going to sleep."
  Start-Sleep -Seconds 2
  [void][AIC.Native]::SetSuspendState($false, $false, $false)
  Write-Log 'Resumed from sleep.'
}

function New-WakeTask([string]$name, $trigger, [int]$holdMinutes, [switch]$NoSleepFlag) {
  $argLine = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Hold -Minutes $holdMinutes"
  if ($NoSleepFlag) { $argLine += ' -NoSleep' }
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argLine
  $settings = New-ScheduledTaskSettingsSet -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Minutes ($holdMinutes + 15)) -MultipleInstances IgnoreNew
  Register-ScheduledTask -TaskPath $TaskFolder -TaskName $name -Action $action -Trigger $trigger -Settings $settings `
    -Description 'AI Companion: wake for the Claude build session, stay awake, then sleep.' -Force | Out-Null
}

function Enable-WakeTimers {
  try {
    powercfg /setacvalueindex SCHEME_CURRENT SUB_SLEEP RTCWAKE 1 | Out-Null
    powercfg /setdcvalueindex SCHEME_CURRENT SUB_SLEEP RTCWAKE 1 | Out-Null
    powercfg /setactive SCHEME_CURRENT | Out-Null
    Write-Log 'Wake timers enabled for the current power plan (plugged in and on battery).'
  } catch { Write-Log "Could not enable wake timers automatically: $($_.Exception.Message). Enable 'Allow wake timers' in Power Options manually." }
}

function Show-Status {
  Get-ScheduledTask -TaskPath $TaskFolder -ErrorAction SilentlyContinue | ForEach-Object {
    $i = $_ | Get-ScheduledTaskInfo
    '{0,-22} next: {1,-20} last: {2,-20} result: {3}' -f $_.TaskName, $i.NextRunTime, $i.LastRunTime, $i.LastTaskResult
  }
  Write-Host "`nLast log lines ($Log):"
  if (Test-Path $Log) { Get-Content $Log -Tail 15 }
  Write-Host "`nRecent sleep (42) / wake (1) events:"
  Get-WinEvent -FilterHashtable @{LogName='System'; Id=1,42; StartTime=(Get-Date).AddHours(-6)} -ErrorAction SilentlyContinue |
    Where-Object { $_.ProviderName -match 'Power-Troubleshooter|Kernel-Power' } |
    Select-Object -First 6 | ForEach-Object { '{0}  {1}' -f $_.TimeCreated, ($_.Message -split "`n")[0] }
}

if ($Hold) { Invoke-HoldThenSleep $Minutes (-not $NoSleep); return }

if ($Uninstall) {
  Get-ScheduledTask -TaskPath $TaskFolder -ErrorAction SilentlyContinue | Unregister-ScheduledTask -Confirm:$false
  Write-Log 'Removed all AI Companion wake/sleep tasks.'
  return
}

if ($Status) { Show-Status; return }

if ($Test) {
  Enable-WakeTimers
  $wakeAt = (Get-Date).AddMinutes(3)
  New-WakeTask -name 'Test-Wake' -trigger (New-ScheduledTaskTrigger -Once -At $wakeAt) -holdMinutes 5 -NoSleepFlag
  Write-Log "TEST: the PC will sleep in about 1 minute and should wake by itself at $($wakeAt.ToString('HH:mm:ss')). Don't touch it until then."
  Start-Sleep -Seconds 60
  Write-Log 'TEST: going to sleep now.'
  [void][AIC.Native]::SetSuspendState($false, $false, $false)
  Start-Sleep -Seconds 20
  Write-Log "TEST: back from sleep at $(Get-Date -Format 'HH:mm:ss')."
  Start-Sleep -Seconds 120
  Show-Status
  Write-Host "`nPASS if the PC woke by itself near $($wakeAt.ToString('HH:mm')) (a wake event above, and 'Awake hold started' in the log)."
  Unregister-ScheduledTask -TaskPath $TaskFolder -TaskName 'Test-Wake' -Confirm:$false
  return
}

if ($Install) {
  Enable-WakeTimers
  foreach ($t in $Times) {
    $at = [datetime]::ParseExact($t, 'HH:mm', $null).AddMinutes(-$LeadMinutes)
    $trigger = New-ScheduledTaskTrigger -Daily -At $at
    $trigger.EndBoundary = $Until.ToString('s')
    New-WakeTask -name ("Wake-" + $t.Replace(':','')) -trigger $trigger -holdMinutes ($LeadMinutes + $AwakeMinutes)
  }
  Write-Log "Installed wake tasks for $($Times -join ', ') (wake $LeadMinutes min early, awake $AwakeMinutes min, then sleep) until $Until."
  Show-Status
  return
}

Get-Help $PSCommandPath -Detailed

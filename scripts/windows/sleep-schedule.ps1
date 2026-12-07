<#
AI Companion: forced sleep at fixed times (owner-run, once). Complements Claude Wake, which wakes the PC
before each run but never forces it back to sleep (Windows' idle sleep can be blocked by open apps).

For each time below, a Windows task puts the PC to sleep, unless someone used the keyboard/mouse in the
last 5 minutes. Default times = 90 min after each scheduled Claude run (02:31, 07:31, 12:31, 17:31, 22:31).

  Install:    powershell -ExecutionPolicy Bypass -File .\scripts\windows\sleep-schedule.ps1 -Install
  Status:     powershell -ExecutionPolicy Bypass -File .\scripts\windows\sleep-schedule.ps1 -Status
  Remove:     powershell -ExecutionPolicy Bypass -File .\scripts\windows\sleep-schedule.ps1 -Uninstall
  Log: %LOCALAPPDATA%\AICompanion\sleep.log
#>
param(
  [switch]$Install, [switch]$Uninstall, [switch]$Status, [switch]$SleepNow,
  [string[]]$Times = @('04:01', '09:01', '14:01', '19:01', '00:01'),
  [datetime]$Until = '2026-12-11T01:00:00',
  [int]$IdleMinutes = 5
)
$ErrorActionPreference = 'Stop'
$TaskPath = '\AICompanion\'
$LogDir = Join-Path $env:LOCALAPPDATA 'AICompanion'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$Log = Join-Path $LogDir 'sleep.log'
function Write-Log([string]$m) { $l = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $m"; Add-Content -Path $Log -Value $l; Write-Host $l }

if ($SleepNow) {
  Add-Type -Namespace AIC -Name Idle -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct LII { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LII p);
public static uint Ms() { var i = new LII(); i.cbSize = (uint)System.Runtime.InteropServices.Marshal.SizeOf(i); GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.dwTime; }
'@
  $idle = [math]::Round([AIC.Idle]::Ms() / 60000, 1)
  if ($idle -lt $IdleMinutes) { Write-Log "Scheduled sleep skipped: PC was used $idle min ago."; return }
  Write-Log "Scheduled sleep: PC idle for $idle min, going to sleep."
  Add-Type -AssemblyName System.Windows.Forms
  # Suspend (not hibernate) so the Claude Wake timers can wake the PC for the next run.
  [void][System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)
  return
}

if ($Uninstall) {
  Get-ScheduledTask -TaskPath $TaskPath -ErrorAction SilentlyContinue | Where-Object TaskName -like 'Sleep-*' | Unregister-ScheduledTask -Confirm:$false
  Write-Log 'Removed the AI Companion scheduled sleep tasks.'
  return
}

if ($Install) {
  foreach ($t in $Times) {
    $at = [datetime]::ParseExact($t, 'HH:mm', $null)
    $trigger = New-ScheduledTaskTrigger -Daily -At $at
    $trigger.EndBoundary = $Until.ToString('s')
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSCommandPath`" -SleepNow -IdleMinutes $IdleMinutes"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskPath $TaskPath -TaskName ("Sleep-" + $t.Replace(':', '')) -Action $action -Trigger $trigger -Settings $settings -Description 'AI Companion: put the PC to sleep after the Claude build run (skipped if the PC is in use).' -Force | Out-Null
  }
  Write-Log "Installed scheduled sleep at $($Times -join ', ') (skipped if used in the last $IdleMinutes min), until $Until."
}

# Status (also printed after -Install)
Get-ScheduledTask -TaskPath $TaskPath -ErrorAction SilentlyContinue | Where-Object TaskName -like 'Sleep-*' | ForEach-Object {
  $i = $_ | Get-ScheduledTaskInfo
  '{0,-12} next: {1,-22} last: {2,-22} result: {3}' -f $_.TaskName, $i.NextRunTime, $i.LastRunTime, $i.LastTaskResult
}
if (Test-Path $Log) { "`nLast log lines:"; Get-Content $Log -Tail 5 }

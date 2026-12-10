param(
  [int]$Port = 3080
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$nodePath = (Get-Command node).Source
$taskName = "VPSGuardWindows"

Write-Host "Registering Scheduled Task '$taskName' to auto-start at boot..."
$action = New-ScheduledTaskAction -Execute $nodePath -Argument "`"$root\server.js`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId "SYSTEM" -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null

Write-Host "Opening TCP port $Port in Windows Firewall..."
if (-not (Get-NetFirewallRule -DisplayName "VPSGuard Web UI ($Port)" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName "VPSGuard Web UI ($Port)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port | Out-Null
}

Start-ScheduledTask -TaskName $taskName
Write-Host "Done! VPSGuard is running on http://localhost:$Port"

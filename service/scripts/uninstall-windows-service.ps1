# Stops and removes the Desk Ox Background Connectivity Service logon task and firewall rules
param(
  [int]$Port = 44700,
  [int]$DiscoveryPort = 44701
)

$TaskName = "DeskOxBackgroundService"

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed scheduled task: $TaskName"
} else {
  Write-Host "Scheduled task $TaskName is not registered."
}

$IsAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

if ($IsAdmin) {
  Remove-NetFirewallRule -DisplayName "Desk Ox WebSocket (TCP $Port)" -ErrorAction SilentlyContinue | Out-Null
  Remove-NetFirewallRule -DisplayName "Desk Ox Discovery (UDP $DiscoveryPort)" -ErrorAction SilentlyContinue | Out-Null
  Write-Host "Removed firewall rules for TCP $Port and UDP $DiscoveryPort."
} else {
  Write-Warning "Not running as Administrator — remove firewall rules manually or re-run elevated."
}

Write-Host "Cleanup complete."

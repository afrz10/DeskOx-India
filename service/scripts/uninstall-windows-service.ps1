# Stops and removes the Desk Ox Background Connectivity Service logon task
$TaskName = "DeskOxBackgroundService"

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed scheduled task: $TaskName"
} else {
  Write-Host "Scheduled task $TaskName is not registered."
}

Remove-NetFirewallRule -DisplayName "Desk Ox WebSocket (TCP 44700)" -ErrorAction SilentlyContinue | Out-Null
Remove-NetFirewallRule -DisplayName "Desk Ox Discovery (UDP 44701)" -ErrorAction SilentlyContinue | Out-Null
Write-Host "Cleanup complete."

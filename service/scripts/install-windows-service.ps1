# Registers Desk Ox Background Connectivity Service to start at Windows logon
# ONLY starts the headless Node.js connectivity service — never opens the UI automatically.
param(
  [string]$ServiceDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [int]$Port = 44700
)

$ErrorActionPreference = "Stop"
$TaskName = "DeskOxBackgroundService"
$NodeExe = (Get-Command node -ErrorAction Stop).Source
$TsxCli = Join-Path $ServiceDir "..\node_modules\tsx\dist\cli.mjs"

if (-not (Test-Path $TsxCli)) {
  throw "tsx runner not found at $TsxCli. Run 'npm install' in the project root first."
}

$Entry = Join-Path $ServiceDir "src\standalone.ts"
$Action = New-ScheduledTaskAction `
  -Execute $NodeExe `
  -Argument "`"$TsxCli`" `"$Entry`"" `
  -WorkingDirectory $ServiceDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -Hidden

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "Desk Ox headless background connectivity service (port $Port)" `
  -Force | Out-Null

# Add Windows Firewall inbound rule for Desk Ox Wi-Fi WebSocket + LAN UDP discovery
New-NetFirewallRule -DisplayName "Desk Ox WebSocket (TCP $Port)" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Private -ErrorAction SilentlyContinue | Out-Null
New-NetFirewallRule -DisplayName "Desk Ox Discovery (UDP 44701)" -Direction Inbound -Protocol UDP -LocalPort 44701 -Action Allow -Profile Private -ErrorAction SilentlyContinue | Out-Null

Start-ScheduledTask -TaskName $TaskName
Write-Host "Desk Ox Background Service registered and started (Task: $TaskName, Port: $Port)."
Write-Host "The main Desk Ox infotainment window will only open when you launch it manually."

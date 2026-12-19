# Registers Desk Ox Background Connectivity Service to start at Windows logon
# ONLY starts the headless Node.js connectivity service — never opens the UI automatically.
param(
  [string]$ServiceDir = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [int]$Port = 44700,
  [int]$DiscoveryPort = 44701
)

$ErrorActionPreference = "Stop"
$TaskName = "DeskOxBackgroundService"
$NodeExe = (Get-Command node -ErrorAction Stop).Source
$TsxCli = Join-Path $ServiceDir "..\node_modules\tsx\dist\cli.mjs"

if (-not (Test-Path $TsxCli)) {
  throw "tsx runner not found at $TsxCli. Run 'npm install' in the project root first."
}

$Entry = Join-Path $ServiceDir "src\standalone.ts"
$CurrentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

$Action = New-ScheduledTaskAction `
  -Execute $NodeExe `
  -Argument "`"$TsxCli`" `"$Entry`" --port $Port --discovery-port $DiscoveryPort" `
  -WorkingDirectory $ServiceDir

$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $CurrentUser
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
  -Description "Desk Ox headless background connectivity service (TCP $Port, UDP $DiscoveryPort)" `
  -Force | Out-Null

# Configure Windows Firewall rules explicitly (requires Administrator privileges)
$IsAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

$WsRuleName = "Desk Ox WebSocket (TCP $Port)"
$UdpRuleName = "Desk Ox Discovery (UDP $DiscoveryPort)"

if ($IsAdmin) {
  Remove-NetFirewallRule -DisplayName $WsRuleName -ErrorAction SilentlyContinue | Out-Null
  Remove-NetFirewallRule -DisplayName $UdpRuleName -ErrorAction SilentlyContinue | Out-Null

  New-NetFirewallRule `
    -DisplayName $WsRuleName `
    -Direction Inbound `
    -Protocol TCP `
    -LocalPort $Port `
    -Action Allow `
    -Profile Private | Out-Null

  New-NetFirewallRule `
    -DisplayName $UdpRuleName `
    -Direction Inbound `
    -Protocol UDP `
    -LocalPort $DiscoveryPort `
    -Action Allow `
    -Profile Private | Out-Null

  Write-Host "Firewall rules configured for Private networks: TCP $Port, UDP $DiscoveryPort."
} else {
  Write-Warning "Not running as Administrator — Windows Firewall rules were NOT added."
  Write-Warning "Re-run this script in an elevated PowerShell prompt so Android devices on Wi-Fi can reach TCP $Port and UDP $DiscoveryPort."
}

# Warn if the active network connection is set to Public (blocks Private-only rules)
try {
  $PublicProfiles = Get-NetConnectionProfile -ErrorAction Stop | Where-Object { $_.NetworkCategory -eq "Public" }
  if ($PublicProfiles) {
    $Names = ($PublicProfiles | ForEach-Object { $_.Name }) -join ", "
    Write-Warning "Active network profile(s) marked 'Public': $Names."
    Write-Warning "Desk Ox firewall rules allow 'Private' networks only. Switch your trusted home Wi-Fi to Private in Windows Settings -> Network & internet -> Wi-Fi."
  }
} catch {
  # Ignore if Get-NetConnectionProfile is unavailable
}

Start-ScheduledTask -TaskName $TaskName
Write-Host "Desk Ox Background Service registered and started (Task: $TaskName, TCP: $Port, UDP: $DiscoveryPort, User: $CurrentUser)."
Write-Host "The main Desk Ox infotainment window will only open when you launch it manually."

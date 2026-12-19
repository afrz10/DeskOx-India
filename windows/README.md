# Desk Ox — Windows Desktop & Background Service

This directory contains the Electron desktop shell for Windows. It wraps the shared React + TypeScript infotainment UI built from the repository root (`/dist`) and connects strictly to the separate headless background connectivity service (`/service`).

## Startup Separation Guarantee
- The **background connectivity service** (`/service/src/standalone.ts`) starts automatically with Windows via Task Scheduler (`service/scripts/install-windows-service.ps1`).
- The **Desk Ox infotainment window** (`/windows`) does **not** register any startup entry and only opens when launched manually by the user.

## Setup (Windows 10 / 11)

1. Install root dependencies and build the shared UI:
   ```powershell
   npm install
   npm run build
   ```

2. Register and start the headless background connectivity service (run PowerShell as Administrator to add the Private-profile firewall rule for TCP 44700 & UDP 44701):
   ```powershell
   .\service\scripts\install-windows-service.ps1
   ```

3. Install Electron dependencies and launch Desk Ox manually:
   ```powershell
   cd windows
   npm install
   npm start
   ```

4. Optional — build the Windows installer (`.exe`):
   ```powershell
   cd windows
   npm run dist
   ```

## Local Data Locations
- Host identity & paired devices: `%LOCALAPPDATA%\DeskOx\`
- Diagnostic logs: `%LOCALAPPDATA%\DeskOx\service.log.jsonl`
- Override directory via `DESK_OX_DATA_DIR` environment variable.

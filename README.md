# Desk Ox

Cross-platform automotive infotainment ecosystem connecting a Windows laptop and an Android smartphone over encrypted Wi-Fi WebSockets (`deskox/1`), with clean architectural separation between components.

## Repository Structure

```
/service   Standalone Node.js background connectivity service + Windows logon scripts
/windows   Electron desktop shell wrapping the shared React infotainment UI (manual launch only)
/android   Native Kotlin + Jetpack Compose Android companion app
/src       Shared React + TypeScript + Tailwind CSS infotainment UI + /companion Web Crypto client
/server.ts Full-stack preview server running DeskOxService alongside the Vite/React UI on port 3000
```

## Milestone 1 — Security & Wire Protocol (`deskox/1`)
- **Identity**: Persistent ECDSA P-256 keypairs (Node.js disk file with `0600` permissions, Android Keystore, Browser Web Crypto).
- **Session Key Exchange**: Fresh ephemeral ECDH P-256 per connection + HKDF-SHA256.
- **Mutual Authentication**: Transcript signatures (IEEE P1363 64-byte `r||s`) verified on both ends.
- **Pairing Verification**: One-time 6-digit pairing code (rate-limited, timing-safe check), 6-digit SAS code derived from handshake transcripts, and explicit manual host approval before trust is saved.
- **Transport Encryption**: AES-256-GCM with 12-byte random IVs, direction-bound AAD, and strict monotonic sequence counters (anti-replay).
- **Reconnection**: Exponential backoff + authenticated challenge-response on reconnect using pinned host/device public keys.

## Quick Verification (Web Preview)
1. Start the server (`npm run dev`, or use the running preview).
2. On **Home** or **Devices**, click **Pair New Device** to generate a real 6-digit code & QR code.
3. Open `/companion` in another tab or device on the same origin/LAN.
4. Enter the 6-digit code, request pairing, verify the matching 6-digit SAS code on both screens, and click **Approve** on the host.
5. Exchange real encrypted two-way messages, send RTT pings, reload `/companion` to verify automatic authenticated reconnection, and inspect real diagnostic events in **Settings -> Diagnostics**.

## Installation Instructions
- **Windows Service & Desktop**: See [`windows/README.md`](windows/README.md).
- **Android Companion**: See [`android/README.md`](android/README.md).

## Current Honest Status
### Working & Verified in Node.js + Browser Preview
- Real `deskox/1` cryptographic pairing, SAS verification, mutual authentication, encrypted messaging, RTT heartbeats, automatic reconnection, persistent host identity/paired registry, and JSONL diagnostics.

### Implemented Source (Needs On-Device Compilation & Testing)
- `/windows/` Electron wrapper and PowerShell Task Scheduler scripts (requires Windows 10/11).
- `/android/` Kotlin + Jetpack Compose project (requires Android Studio + physical Android 8.0+ phone).

### Remaining for Milestone 2
- USB wired transport (ADB reverse / Android Open Accessory 2.0)
- Bluetooth RFCOMM / BLE transport
- Android `NotificationListenerService` & `MediaSession` sharing
- Encrypted file transfer
- Navigation map SDK & GPS handoff

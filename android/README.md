# Desk Ox — Android Companion App (Kotlin + Jetpack Compose)

This module is the native Android companion application implementing **Milestone 1**:
- Android Keystore ECDSA P-256 identity keypair
- Encrypted pairing with Windows host (`deskox/1`: ECDH P-256, HKDF-SHA256, AES-256-GCM, IEEE P1363 signatures)
- 6-digit SAS verification code matching the Windows Desk Ox window
- UDP LAN host discovery (`44701`) + manual WebSocket URL entry
- Persistent Foreground Service with `ConnectivityManager` Wi-Fi auto-reconnect
- Connection status, encrypted two-way messaging, RTT pings, preferences, permissions status, and diagnostic logs

## Milestone 2 (Not Yet Implemented)
- Notification forwarding (`NotificationListenerService`)
- `MediaSession` track metadata & playback controls
- File transfer channel
- USB (ADB / AOA2) and Bluetooth (RFCOMM / BLE) transports

## Build & Install (Android Studio)
1. Open the `/android` folder in **Android Studio Ladybug or newer**.
2. Let Gradle sync with JDK 17.
3. Connect an Android 8.0+ (API 26+) device on the same Wi-Fi network as your Windows laptop.
4. Click **Run** to install the debug APK.
5. On Windows, open Desk Ox -> **Devices** -> **Pair New Device**.
6. On Android, tap **Scan Local Wi-Fi** (or enter `ws://<windows-ip>:44700/ws/device`), enter the 6-digit pairing code, confirm the matching SAS code, and click **Approve** on Windows.

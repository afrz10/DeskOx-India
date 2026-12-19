/**
 * Shared Desk Ox Wire Protocol v1 (deskox/1) types.
 * Zero Node-only imports so both the Node.js service and browser clients share exact contracts.
 */

export const DESK_OX_PROTOCOL = 'deskox/1';

export type DevicePlatform = 'android' | 'web-companion';
export type TransportType = 'wifi' | 'usb' | 'bluetooth';
export type ConnectionState =
  | 'disconnected'
  | 'handshaking'
  | 'awaiting_approval'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  component: string;
  event: string;
  message: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface PairedDeviceRecord {
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  model: string;
  appVersion: string;
  identityPubKey: string;
  fingerprint: string;
  pairedAt: string;
  lastSeen: string;
  preferredTransport: TransportType;
}

export interface LiveDeviceStatus extends PairedDeviceRecord {
  state: ConnectionState;
  activeTransport: TransportType | null;
  connectedAt: string | null;
  remoteAddress: string | null;
  rttMs: number | null;
  lastHeartbeatAt: string | null;
  messagesSent: number;
  messagesReceived: number;
  lastError: string | null;
}

export interface PendingPairingRequest {
  requestId: string;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  model: string;
  appVersion: string;
  fingerprint: string;
  sasCode: string;
  remoteAddress: string;
  requestedAt: string;
  expiresAt: string;
}

export interface PairingSessionInfo {
  active: boolean;
  sessionId: string | null;
  pairingCode: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  attemptsUsed: number;
  maxAttempts: number;
}

export interface HostMessage {
  id: string;
  deviceId: string;
  deviceName: string;
  direction: 'inbound' | 'outbound';
  channel: 'text' | 'system' | 'media' | 'notification';
  text: string;
  timestamp: string;
  encrypted: true;
  rttMs?: number;
}

export interface NetworkInterfaceInfo {
  name: string;
  address: string;
  family: string;
  internal: boolean;
}

export interface ServiceSettings {
  hostName: string;
  pairingWindowSeconds: number;
  requireManualApproval: true;
  preferredTransport: TransportType;
  heartbeatIntervalMs: number;
  autoStartConfigured: boolean;
}

export interface TransportCapability {
  id: TransportType;
  label: string;
  status: 'active' | 'planned';
  detail: string;
  milestone: string;
}

export interface HostSnapshot {
  protocol: string;
  hostId: string;
  hostName: string;
  hostFingerprint: string;
  hostIdentityPubKey: string;
  serviceStartedAt: string;
  listenPort: number;
  networkInterfaces: NetworkInterfaceInfo[];
  settings: ServiceSettings;
  pairingSession: PairingSessionInfo;
  pendingPairings: PendingPairingRequest[];
  devices: LiveDeviceStatus[];
  messages: HostMessage[];
  transports: TransportCapability[];
  logs: LogEntry[];
}

/* ---------- Device <-> Service Wire Messages ---------- */

export interface WireHello {
  type: 'hello';
  protocol: typeof DESK_OX_PROTOCOL;
  mode: 'pair' | 'reconnect';
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  model: string;
  appVersion: string;
  identityPubKey: string; // SPKI DER base64
  ephemeralPubKey: string; // SPKI DER base64
  nonce: string; // 32 bytes base64
  pairingCode?: string; // 6 digits when mode === 'pair'
}

export interface WireServerHello {
  type: 'server_hello';
  protocol: typeof DESK_OX_PROTOCOL;
  hostId: string;
  hostName: string;
  identityPubKey: string; // SPKI DER base64
  ephemeralPubKey: string; // SPKI DER base64
  nonce: string; // 32 bytes base64
  signature: string; // ECDSA P-256 IEEE P1363 64B base64
  sasCode: string; // "XXX XXX"
  requiresApproval: boolean;
}

export interface WireClientAuth {
  type: 'client_auth';
  signature: string; // ECDSA P-256 IEEE P1363 64B base64
}

export interface WireEncryptedEnvelope {
  type: 'enc';
  seq: number;
  iv: string; // 12 bytes base64
  ct: string; // ciphertext + 16B GCM tag base64
}

export interface WireError {
  type: 'error';
  code: string;
  message: string;
}

export interface WirePairPending {
  type: 'pair_pending';
  requestId: string;
  sasCode: string;
  expiresAt: string;
}

export type WireFrame =
  | WireHello
  | WireServerHello
  | WireClientAuth
  | WireEncryptedEnvelope
  | WirePairPending
  | WireError;

/* ---------- Decrypted Application Payloads ---------- */

export type AppPayload =
  | {
      kind: 'auth_ok';
      hostId: string;
      hostName: string;
      paired: true;
      reconnected: boolean;
      serverTime: string;
    }
  | {
      kind: 'pair_rejected';
      reason: string;
    }
  | {
      kind: 'ping';
      id: string;
      sentAt: number;
    }
  | {
      kind: 'pong';
      id: string;
      echoSentAt: number;
      respondedAt: number;
    }
  | {
      kind: 'chat';
      id: string;
      text: string;
      sentAt: string;
    }
  | {
      kind: 'chat_ack';
      id: string;
      receivedAt: string;
    }
  | {
      kind: 'device_info';
      batteryPercent?: number;
      networkType?: string;
    }
  | {
      kind: 'disconnect';
      reason: string;
    };

/* ---------- Host UI Control Plane Messages ---------- */

export type HostServerEvent =
  | { type: 'snapshot'; payload: HostSnapshot }
  | { type: 'log'; payload: LogEntry }
  | { type: 'message'; payload: HostMessage };

import crypto from 'node:crypto';
import os from 'node:os';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import {
  buildClientTranscript,
  buildServerTranscript,
  computeIdentityFingerprint,
  computeSasCode,
  constantTimeStringEqual,
  decryptEnvelope,
  deriveSessionKey,
  encryptEnvelope,
  generateEphemeralEcdh,
  generateNonceBase64,
  generatePairingCode,
  importEcPublicKeySpki,
  signTranscriptP1363,
  verifyTranscriptP1363,
  type IdentityKeyPair,
} from './crypto.ts';
import { DiagnosticLogger } from './logger.ts';
import { DeskOxStore } from './storage.ts';
import {
  DESK_OX_PROTOCOL,
  type AppPayload,
  type ConnectionState,
  type DevicePlatform,
  type HostMessage,
  type HostServerEvent,
  type HostSnapshot,
  type LiveDeviceStatus,
  type NetworkInterfaceInfo,
  type PairedDeviceRecord,
  type PairingSessionInfo,
  type PendingPairingRequest,
  type ServiceSettings,
  type TransportCapability,
  type WireClientAuth,
  type WireEncryptedEnvelope,
  type WireFrame,
  type WireHello,
  type WireServerHello,
} from './types.ts';

interface ActiveDeviceSession {
  ws: WebSocket;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  model: string;
  appVersion: string;
  identityPubKey: string;
  fingerprint: string;
  mode: 'pair' | 'reconnect';
  state: ConnectionState;
  remoteAddress: string;
  ephemeralPrivateKey: crypto.KeyObject;
  ephemeralPublicSpki: string;
  clientEphemeralPub: string;
  clientNonce: string;
  serverNonce: string;
  sasCode: string;
  sessionKey: Buffer;
  sendSeq: number;
  recvSeq: number;
  connectedAt: string | null;
  rttMs: number | null;
  lastHeartbeatAt: string | null;
  lastPongAt: number;
  lastWsPongAt: number;
  messagesSent: number;
  messagesReceived: number;
  lastError: string | null;
  handshakeStage: 'await_client_auth' | 'await_approval' | 'authenticated';
  requestId?: string;
  clearHelloTimeout?: () => void;
}

interface InternalPairingSession {
  sessionId: string;
  pairingCode: string;
  createdAt: string;
  expiresAt: string;
  attemptsUsed: number;
  maxAttempts: number;
  timer: ReturnType<typeof setTimeout>;
}

interface InternalPendingPairing {
  request: PendingPairingRequest;
  session: ActiveDeviceSession;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_MESSAGES = 120;
const APPROVAL_TIMEOUT_MS = 90_000;
const MAX_PAIRING_ATTEMPTS = 5;

function getRemoteAddress(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim().length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function sanitizeLabel(input: unknown, fallback: string, maxLen = 40): string {
  if (typeof input !== 'string') return fallback;
  const cleaned = input.replace(/[\x00-\x1f\x7f]/g, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, maxLen) : fallback;
}

const VIRTUAL_ADAPTER_RE =
  /(vethernet|hyper-v|wsl|docker|virtualbox|vbox|vmware|vmnet|tailscale|zerotier|wireguard|tun|tap|teredo|isatap|bluetooth|npcap)/i;

function classifyIpv4Priority(ifaceName: string, address: string): number {
  if (address.startsWith('169.254.')) return 50; // Link-local APIPA
  const isVirtual = VIRTUAL_ADAPTER_RE.test(ifaceName);
  const isRfc1918 =
    address.startsWith('192.168.') ||
    address.startsWith('10.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(address);
  if (!isVirtual && isRfc1918) return 0; // Primary LAN/Wi-Fi candidate
  if (!isVirtual) return 10;
  if (isRfc1918) return 30;
  return 40;
}

function collectNetworkInterfaces(): NetworkInterfaceInfo[] {
  const ifaces = os.networkInterfaces();
  const list: NetworkInterfaceInfo[] = [];
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' || entry.family === 'IPv6') {
        if (entry.internal) continue;
        // Skip IPv4 link-local APIPA addresses when choosing LAN endpoints
        if (entry.family === 'IPv4' && entry.address.startsWith('169.254.')) continue;
        // Skip IPv6 link-local addresses
        if (entry.family === 'IPv6' && entry.address.toLowerCase().startsWith('fe80:')) continue;
        list.push({
          name,
          address: entry.address,
          family: entry.family,
          internal: entry.internal,
        });
      }
    }
  }
  return list.sort((a, b) => {
    if (a.family !== b.family) return a.family === 'IPv4' ? -1 : 1;
    if (a.family === 'IPv4') {
      const pa = classifyIpv4Priority(a.name, a.address);
      const pb = classifyIpv4Priority(b.name, b.address);
      if (pa !== pb) return pa - pb;
    }
    return a.name.localeCompare(b.name);
  });
}

export class DeskOxService {
  readonly store: DeskOxStore;
  readonly logger: DiagnosticLogger;
  readonly identity: IdentityKeyPair;
  readonly listenPort: number;
  readonly serviceStartedAt: string;

  readonly deviceWss: WebSocketServer;
  readonly hostWss: WebSocketServer;

  private settings: ServiceSettings;
  private pairedDevices = new Map<string, PairedDeviceRecord>();
  private activeSessions = new Map<string, ActiveDeviceSession>();
  private pendingPairings = new Map<string, InternalPendingPairing>();
  private pairingSession: InternalPairingSession | null = null;
  private messages: HostMessage[] = [];
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimeoutMsOverride?: number;
  private lastKnownError = new Map<string, string>();
  private hostClients = new Set<WebSocket>();

  constructor(options: { listenPort: number; dataDir?: string; heartbeatTimeoutMs?: number; heartbeatIntervalMs?: number }) {
    this.listenPort = options.listenPort;
    this.heartbeatTimeoutMsOverride = options.heartbeatTimeoutMs;
    this.serviceStartedAt = new Date().toISOString();
    this.store = new DeskOxStore(options.dataDir);
    this.logger = new DiagnosticLogger(this.store.dataDir);

    const { identity, created } = this.store.loadOrCreateIdentity();
    this.identity = identity;
    this.settings = this.store.loadSettings();
    if (typeof options.heartbeatIntervalMs === 'number' && options.heartbeatIntervalMs >= 200) {
      this.settings.heartbeatIntervalMs = Math.round(options.heartbeatIntervalMs);
    }

    for (const rec of this.store.loadPairedDevices()) {
      this.pairedDevices.set(rec.deviceId, rec);
    }

    this.deviceWss = new WebSocketServer({
      noServer: true,
      maxPayload: 64 * 1024,
    });
    this.hostWss = new WebSocketServer({
      noServer: true,
      maxPayload: 64 * 1024,
    });

    this.deviceWss.on('connection', (ws, req) => this.handleDeviceConnection(ws, req));
    this.hostWss.on('connection', (ws) => this.handleHostConnection(ws));

    this.logger.subscribe((entry) => {
      this.broadcastHostEvent({ type: 'log', payload: entry });
    });

    this.logger.info(
      'service',
      created ? 'identity_created' : 'identity_loaded',
      created
        ? `Generated new host ECDSA P-256 identity (${this.identity.fingerprint})`
        : `Loaded persistent host identity (${this.identity.fingerprint})`,
      { hostId: this.identity.deviceId, listenPort: this.listenPort, pairedCount: this.pairedDevices.size },
    );

    this.startHeartbeatLoop();
  }

  private getHeartbeatTimeoutMs(): number {
    if (typeof this.heartbeatTimeoutMsOverride === 'number' && this.heartbeatTimeoutMsOverride > 0) {
      return this.heartbeatTimeoutMsOverride;
    }
    return Math.max(this.settings.heartbeatIntervalMs * 3, 15_000);
  }

  private startHeartbeatLoop(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      const timeoutMs = this.getHeartbeatTimeoutMs();
      for (const session of Array.from(this.activeSessions.values())) {
        if (session.handshakeStage !== 'authenticated') continue;
        if (session.ws.readyState !== WebSocket.OPEN) {
          this.activeSessions.delete(session.deviceId);
          this.broadcastSnapshot();
          continue;
        }

        const lastAliveAt = Math.max(session.lastPongAt, session.lastWsPongAt);
        if (now - lastAliveAt > timeoutMs) {
          const msg = `Connection timed out after ${Math.round((now - lastAliveAt) / 1000)}s without heartbeat response`;
          session.lastError = msg;
          this.lastKnownError.set(session.deviceId, msg);
          this.logger.warn('connection', 'heartbeat_timeout', `${session.deviceName}: ${msg}`, {
            deviceId: session.deviceId,
            timeoutMs,
          });
          try {
            session.ws.terminate();
          } catch {
            // Socket already destroyed
          }
          continue;
        }

        try {
          session.ws.ping();
        } catch {
          // Handled on next tick or socket error
        }

        this.sendEncrypted(session, {
          kind: 'ping',
          id: crypto.randomUUID(),
          sentAt: now,
        });
      }
    }, this.settings.heartbeatIntervalMs);
  }

  shutdown(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pairingSession) {
      clearTimeout(this.pairingSession.timer);
      this.pairingSession = null;
    }
    for (const pending of this.pendingPairings.values()) {
      clearTimeout(pending.timer);
      pending.session.ws.close(1001, 'Service shutting down');
    }
    this.pendingPairings.clear();
    for (const session of this.activeSessions.values()) {
      session.ws.close(1001, 'Service shutting down');
    }
    this.activeSessions.clear();
    for (const client of this.hostClients) {
      client.close(1001, 'Service shutting down');
    }
    this.hostClients.clear();
    this.deviceWss.close();
    this.hostWss.close();
  }

  getTransports(): TransportCapability[] {
    return [
      {
        id: 'wifi',
        label: 'Wi-Fi',
        status: 'active',
        detail: `WebSocket (deskox/1) on port ${this.listenPort} with ECDH P-256 + AES-256-GCM`,
        milestone: 'Milestone 1',
      },
      {
        id: 'usb',
        label: 'USB',
        status: 'planned',
        detail: 'ADB reverse tunnel / Android Open Accessory 2.0 wired transport',
        milestone: 'Milestone 2',
      },
      {
        id: 'bluetooth',
        label: 'Bluetooth',
        status: 'planned',
        detail: 'Native Windows WinRT RFCOMM & Android BluetoothSocket fallback',
        milestone: 'Milestone 2',
      },
    ];
  }

  getSnapshot(): HostSnapshot {
    const devices: LiveDeviceStatus[] = [];

    for (const record of this.pairedDevices.values()) {
      const live = this.activeSessions.get(record.deviceId);
      const isConnected = live?.handshakeStage === 'authenticated' && live.ws.readyState === WebSocket.OPEN;
      devices.push({
        ...record,
        state: isConnected ? 'connected' : live ? live.state : 'disconnected',
        activeTransport: isConnected ? 'wifi' : null,
        connectedAt: isConnected ? live.connectedAt : null,
        remoteAddress: live ? live.remoteAddress : null,
        rttMs: isConnected ? live.rttMs : null,
        lastHeartbeatAt: isConnected ? live.lastHeartbeatAt : null,
        messagesSent: live ? live.messagesSent : 0,
        messagesReceived: live ? live.messagesReceived : 0,
        lastError: this.lastKnownError.get(record.deviceId) ?? null,
      });
    }

    devices.sort((a, b) => {
      if (a.state === 'connected' && b.state !== 'connected') return -1;
      if (a.state !== 'connected' && b.state === 'connected') return 1;
      return b.lastSeen.localeCompare(a.lastSeen);
    });

    const pairingSession: PairingSessionInfo = this.pairingSession
      ? {
          active: true,
          sessionId: this.pairingSession.sessionId,
          pairingCode: this.pairingSession.pairingCode,
          createdAt: this.pairingSession.createdAt,
          expiresAt: this.pairingSession.expiresAt,
          attemptsUsed: this.pairingSession.attemptsUsed,
          maxAttempts: this.pairingSession.maxAttempts,
        }
      : {
          active: false,
          sessionId: null,
          pairingCode: null,
          createdAt: null,
          expiresAt: null,
          attemptsUsed: 0,
          maxAttempts: MAX_PAIRING_ATTEMPTS,
        };

    return {
      protocol: DESK_OX_PROTOCOL,
      hostId: this.identity.deviceId,
      hostName: this.settings.hostName,
      hostFingerprint: this.identity.fingerprint,
      hostIdentityPubKey: this.identity.publicKeySpkiBase64,
      serviceStartedAt: this.serviceStartedAt,
      listenPort: this.listenPort,
      networkInterfaces: collectNetworkInterfaces(),
      settings: { ...this.settings },
      pairingSession,
      pendingPairings: Array.from(this.pendingPairings.values()).map((p) => p.request),
      devices,
      messages: [...this.messages],
      transports: this.getTransports(),
      logs: this.logger.getEntries(),
    };
  }

  private broadcastHostEvent(event: HostServerEvent): void {
    const serialized = JSON.stringify(event);
    for (const client of this.hostClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  private broadcastSnapshot(): void {
    this.broadcastHostEvent({ type: 'snapshot', payload: this.getSnapshot() });
  }

  private pushMessage(msg: HostMessage): void {
    this.messages.push(msg);
    if (this.messages.length > MAX_MESSAGES) {
      this.messages.splice(0, this.messages.length - MAX_MESSAGES);
    }
    this.broadcastHostEvent({ type: 'message', payload: msg });
  }

  /* ---------- Host Control Plane Actions ---------- */

  startPairingSession(): PairingSessionInfo {
    if (this.pairingSession) {
      clearTimeout(this.pairingSession.timer);
    }

    const sessionId = crypto.randomUUID();
    const pairingCode = generatePairingCode();
    const now = Date.now();
    const expiresAt = new Date(now + this.settings.pairingWindowSeconds * 1000).toISOString();

    const timer = setTimeout(() => {
      if (this.pairingSession?.sessionId === sessionId) {
        this.pairingSession = null;
        this.logger.info('pairing', 'session_expired', 'Pairing session expired automatically');
        this.broadcastSnapshot();
      }
    }, this.settings.pairingWindowSeconds * 1000);

    this.pairingSession = {
      sessionId,
      pairingCode,
      createdAt: new Date(now).toISOString(),
      expiresAt,
      attemptsUsed: 0,
      maxAttempts: MAX_PAIRING_ATTEMPTS,
      timer,
    };

    this.logger.info(
      'pairing',
      'session_started',
      `Opened pairing window for ${this.settings.pairingWindowSeconds}s`,
      { sessionId },
    );

    this.broadcastSnapshot();
    return this.getSnapshot().pairingSession;
  }

  cancelPairingSession(): void {
    if (!this.pairingSession) return;
    clearTimeout(this.pairingSession.timer);
    this.pairingSession = null;
    this.logger.info('pairing', 'session_cancelled', 'Pairing window closed by host');
    this.broadcastSnapshot();
  }

  approvePairing(requestId: string): { ok: boolean; error?: string } {
    const pending = this.pendingPairings.get(requestId);
    if (!pending) {
      return { ok: false, error: 'Pairing request not found or expired' };
    }

    clearTimeout(pending.timer);
    this.pendingPairings.delete(requestId);

    const { session } = pending;
    if (session.ws.readyState !== WebSocket.OPEN) {
      return { ok: false, error: 'Device disconnected before approval completed' };
    }

    const nowIso = new Date().toISOString();
    const record: PairedDeviceRecord = {
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      platform: session.platform,
      model: session.model,
      appVersion: session.appVersion,
      identityPubKey: session.identityPubKey,
      fingerprint: session.fingerprint,
      pairedAt: nowIso,
      lastSeen: nowIso,
      preferredTransport: 'wifi',
    };

    this.pairedDevices.set(record.deviceId, record);
    this.store.savePairedDevices(Array.from(this.pairedDevices.values()));

    // Close any stale session for same device ID
    const previous = this.activeSessions.get(session.deviceId);
    if (previous && previous !== session) {
      previous.ws.close(4000, 'Replaced by new authenticated session');
    }

    const nowMs = Date.now();
    session.handshakeStage = 'authenticated';
    session.state = 'connected';
    session.connectedAt = nowIso;
    session.lastPongAt = nowMs;
    session.lastWsPongAt = nowMs;
    session.lastError = null;
    session.clearHelloTimeout?.();
    this.lastKnownError.delete(session.deviceId);
    this.activeSessions.set(session.deviceId, session);

    // Close active pairing window once a device is approved
    if (this.pairingSession) {
      clearTimeout(this.pairingSession.timer);
      this.pairingSession = null;
    }

    this.sendEncrypted(session, {
      kind: 'auth_ok',
      hostId: this.identity.deviceId,
      hostName: this.settings.hostName,
      paired: true,
      reconnected: false,
      serverTime: nowIso,
    });

    this.pushMessage({
      id: crypto.randomUUID(),
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      direction: 'inbound',
      channel: 'system',
      text: `Paired and connected (${session.fingerprint})`,
      timestamp: nowIso,
      encrypted: true,
    });

    this.logger.info(
      'pairing',
      'pairing_approved',
      `Approved pairing for ${session.deviceName} (${session.fingerprint})`,
      { deviceId: session.deviceId, platform: session.platform },
    );

    this.broadcastSnapshot();
    return { ok: true };
  }

  rejectPairing(requestId: string, reason = 'Rejected by Desk Ox host'): { ok: boolean; error?: string } {
    const pending = this.pendingPairings.get(requestId);
    if (!pending) {
      return { ok: false, error: 'Pairing request not found or expired' };
    }

    clearTimeout(pending.timer);
    this.pendingPairings.delete(requestId);

    const { session } = pending;
    if (session.ws.readyState === WebSocket.OPEN) {
      this.sendEncrypted(session, { kind: 'pair_rejected', reason });
      setTimeout(() => session.ws.close(4003, 'Pairing rejected'), 120);
    }

    this.logger.warn(
      'pairing',
      'pairing_rejected',
      `Rejected pairing request from ${session.deviceName}`,
      { deviceId: session.deviceId, fingerprint: session.fingerprint },
    );

    this.broadcastSnapshot();
    return { ok: true };
  }

  sendChatMessage(deviceId: string, text: string): { ok: boolean; error?: string; message?: HostMessage } {
    const cleanText = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, 1000);
    if (!cleanText) return { ok: false, error: 'Message text cannot be empty' };

    const session = this.activeSessions.get(deviceId);
    if (!session || session.handshakeStage !== 'authenticated' || session.ws.readyState !== WebSocket.OPEN) {
      return { ok: false, error: 'Device is not currently connected' };
    }

    const id = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    this.sendEncrypted(session, {
      kind: 'chat',
      id,
      text: cleanText,
      sentAt: timestamp,
    });

    session.messagesSent += 1;
    const msg: HostMessage = {
      id,
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      direction: 'outbound',
      channel: 'text',
      text: cleanText,
      timestamp,
      encrypted: true,
    };
    this.pushMessage(msg);
    this.logger.info('messaging', 'message_sent', `Sent encrypted message to ${session.deviceName}`, {
      deviceId: session.deviceId,
      bytes: Buffer.byteLength(cleanText, 'utf8'),
    });
    this.broadcastSnapshot();
    return { ok: true, message: msg };
  }

  pingDevice(deviceId: string): { ok: boolean; error?: string } {
    const session = this.activeSessions.get(deviceId);
    if (!session || session.handshakeStage !== 'authenticated' || session.ws.readyState !== WebSocket.OPEN) {
      return { ok: false, error: 'Device is not currently connected' };
    }
    this.sendEncrypted(session, {
      kind: 'ping',
      id: crypto.randomUUID(),
      sentAt: Date.now(),
    });
    return { ok: true };
  }

  disconnectDevice(deviceId: string): { ok: boolean } {
    const session = this.activeSessions.get(deviceId);
    if (session && session.ws.readyState === WebSocket.OPEN) {
      this.sendEncrypted(session, { kind: 'disconnect', reason: 'Disconnected by host' });
      session.ws.close(1000, 'Disconnected by host');
      this.logger.info('connection', 'host_disconnect', `Disconnected ${session.deviceName}`, { deviceId });
      return { ok: true };
    }
    return { ok: false };
  }

  forgetDevice(deviceId: string): { ok: boolean } {
    const existing = this.pairedDevices.get(deviceId);
    if (!existing) return { ok: false };

    const session = this.activeSessions.get(deviceId);
    if (session) {
      if (session.ws.readyState === WebSocket.OPEN) {
        this.sendEncrypted(session, { kind: 'disconnect', reason: 'Device unpaired by host' });
        session.ws.close(4001, 'Device unpaired');
      }
      this.activeSessions.delete(deviceId);
    }

    this.pairedDevices.delete(deviceId);
    this.lastKnownError.delete(deviceId);
    this.store.savePairedDevices(Array.from(this.pairedDevices.values()));
    this.messages = this.messages.filter((m) => m.deviceId !== deviceId);

    this.logger.warn('pairing', 'device_forgotten', `Removed paired device ${existing.deviceName}`, {
      deviceId,
      fingerprint: existing.fingerprint,
    });
    this.broadcastSnapshot();
    return { ok: true };
  }

  updateSettings(patch: Partial<ServiceSettings>): ServiceSettings {
    const next: ServiceSettings = {
      ...this.settings,
      hostName:
        typeof patch.hostName === 'string' && patch.hostName.trim().length > 0
          ? sanitizeLabel(patch.hostName, this.settings.hostName, 32)
          : this.settings.hostName,
      pairingWindowSeconds:
        typeof patch.pairingWindowSeconds === 'number' &&
        patch.pairingWindowSeconds >= 60 &&
        patch.pairingWindowSeconds <= 600
          ? Math.round(patch.pairingWindowSeconds)
          : this.settings.pairingWindowSeconds,
      requireManualApproval: true,
      preferredTransport:
        patch.preferredTransport === 'wifi' ||
        patch.preferredTransport === 'usb' ||
        patch.preferredTransport === 'bluetooth'
          ? patch.preferredTransport
          : this.settings.preferredTransport,
      heartbeatIntervalMs:
        typeof patch.heartbeatIntervalMs === 'number' &&
        patch.heartbeatIntervalMs >= 2000 &&
        patch.heartbeatIntervalMs <= 30000
          ? Math.round(patch.heartbeatIntervalMs)
          : this.settings.heartbeatIntervalMs,
      autoStartConfigured:
        typeof patch.autoStartConfigured === 'boolean'
          ? patch.autoStartConfigured
          : this.settings.autoStartConfigured,
    };

    this.settings = next;
    this.store.saveSettings(next);
    this.startHeartbeatLoop();
    this.logger.info('settings', 'settings_updated', 'Updated connectivity service settings', {
      hostName: next.hostName,
      pairingWindowSeconds: next.pairingWindowSeconds,
      heartbeatIntervalMs: next.heartbeatIntervalMs,
    });
    this.broadcastSnapshot();
    return { ...next };
  }

  clearLogs(): void {
    this.logger.clear();
    this.logger.info('diagnostics', 'logs_cleared', 'Diagnostic log buffer cleared by host');
    this.broadcastSnapshot();
  }

  /* ---------- WebSocket Handlers ---------- */

  private handleHostConnection(ws: WebSocket): void {
    this.hostClients.add(ws);
    ws.send(JSON.stringify({ type: 'snapshot', payload: this.getSnapshot() } satisfies HostServerEvent));

    ws.on('close', () => {
      this.hostClients.delete(ws);
    });
    ws.on('error', () => {
      this.hostClients.delete(ws);
    });
  }

  private sendWire(ws: WebSocket, frame: WireFrame): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(frame));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn('connection', 'send_failed', `Failed to send WebSocket frame: ${msg}`);
      return false;
    }
  }

  private sendEncrypted(session: ActiveDeviceSession, payload: AppPayload): boolean {
    if (session.ws.readyState !== WebSocket.OPEN) return false;
    session.sendSeq += 1;
    const envelope = encryptEnvelope(session.sessionKey, 's2c', session.sendSeq, payload);
    return this.sendWire(session.ws, envelope);
  }

  private handleDeviceConnection(ws: WebSocket, req: IncomingMessage): void {
    const remoteAddress = getRemoteAddress(req);
    let session: ActiveDeviceSession | null = null;
    let helloTimeout: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      if (!session || session.handshakeStage !== 'authenticated') {
        if (session?.handshakeStage === 'await_approval') return;
        this.sendWire(ws, { type: 'error', code: 'HANDSHAKE_TIMEOUT', message: 'Handshake timed out' });
        ws.close(4008, 'Handshake timeout');
      }
    }, 15_000);

    const clearHelloTimeout = () => {
      if (helloTimeout) {
        clearTimeout(helloTimeout);
        helloTimeout = null;
      }
    };

    ws.on('pong', () => {
      if (session) {
        session.lastWsPongAt = Date.now();
      }
    });

    ws.on('message', (data) => {
      try {
        const raw = typeof data === 'string' ? data : data.toString('utf8');
        const frame = JSON.parse(raw) as Partial<WireFrame>;

        if (!session) {
          if (frame.type !== 'hello') {
            this.sendWire(ws, { type: 'error', code: 'EXPECTED_HELLO', message: 'Expected hello frame first' });
            ws.close(4002, 'Protocol error');
            return;
          }
          const created = this.processHello(ws, remoteAddress, frame as WireHello, clearHelloTimeout);
          if (!created) return;
          session = created;
          return;
        }

        if (session.handshakeStage === 'await_client_auth') {
          if (frame.type !== 'client_auth' || typeof frame.signature !== 'string') {
            this.sendWire(ws, { type: 'error', code: 'EXPECTED_AUTH', message: 'Expected client_auth signature' });
            ws.close(4002, 'Protocol error');
            return;
          }
          this.processClientAuth(session, frame as WireClientAuth);
          return;
        }

        if (session.handshakeStage === 'authenticated') {
          if (frame.type !== 'enc') {
            this.sendWire(ws, { type: 'error', code: 'ENCRYPTION_REQUIRED', message: 'Unencrypted frame rejected' });
            return;
          }
          this.processEncryptedFrame(session, frame as WireEncryptedEnvelope);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid protocol message';
        this.logger.warn('protocol', 'frame_error', `Rejected invalid device frame: ${msg}`, { remoteAddress });
        this.sendWire(ws, { type: 'error', code: 'FRAME_ERROR', message: msg });
        ws.close(4002, 'Frame error');
      }
    });

    ws.on('close', (code, reason) => {
      if (helloTimeout) {
        clearTimeout(helloTimeout);
        helloTimeout = null;
      }
      if (!session) return;

      if (session.requestId) {
        const pending = this.pendingPairings.get(session.requestId);
        if (pending && pending.session === session) {
          clearTimeout(pending.timer);
          this.pendingPairings.delete(session.requestId);
        }
      }

      if (this.activeSessions.get(session.deviceId) === session) {
        this.activeSessions.delete(session.deviceId);
        if (session.handshakeStage === 'authenticated') {
          this.logger.info(
            'connection',
            'device_disconnected',
            `${session.deviceName} disconnected (code ${code})`,
            { deviceId: session.deviceId, reason: reason.toString() || 'none' },
          );
          this.pushMessage({
            id: crypto.randomUUID(),
            deviceId: session.deviceId,
            deviceName: session.deviceName,
            direction: 'inbound',
            channel: 'system',
            text: `Disconnected (code ${code})`,
            timestamp: new Date().toISOString(),
            encrypted: true,
          });
        }
        this.broadcastSnapshot();
      }
    });

    ws.on('error', (err) => {
      if (session) {
        this.lastKnownError.set(session.deviceId, err.message);
        this.logger.error('connection', 'socket_error', `Socket error for ${session.deviceName}: ${err.message}`, {
          deviceId: session.deviceId,
        });
      }
    });
  }

  private processHello(
    ws: WebSocket,
    remoteAddress: string,
    hello: WireHello,
    clearHelloTimeout: () => void,
  ): ActiveDeviceSession | null {
    if (hello.protocol !== DESK_OX_PROTOCOL) {
      this.sendWire(ws, { type: 'error', code: 'PROTOCOL_MISMATCH', message: 'Unsupported protocol version' });
      ws.close(4002, 'Protocol mismatch');
      return null;
    }

    if (hello.mode !== 'pair' && hello.mode !== 'reconnect') {
      this.sendWire(ws, { type: 'error', code: 'INVALID_MODE', message: 'Invalid handshake mode' });
      ws.close(4002, 'Invalid mode');
      return null;
    }

    if (
      typeof hello.identityPubKey !== 'string' ||
      typeof hello.ephemeralPubKey !== 'string' ||
      typeof hello.nonce !== 'string'
    ) {
      this.sendWire(ws, { type: 'error', code: 'MISSING_KEYS', message: 'Missing cryptographic handshake fields' });
      ws.close(4002, 'Missing keys');
      return null;
    }

    // Validate EC P-256 keys strictly
    importEcPublicKeySpki(hello.identityPubKey);
    importEcPublicKeySpki(hello.ephemeralPubKey);
    const clientNonceBuf = Buffer.from(hello.nonce, 'base64');
    if (clientNonceBuf.length < 16 || clientNonceBuf.length > 64) {
      this.sendWire(ws, { type: 'error', code: 'INVALID_NONCE', message: 'Client nonce length invalid' });
      ws.close(4002, 'Invalid nonce');
      return null;
    }

    const { deviceId, fingerprint } = computeIdentityFingerprint(hello.identityPubKey);
    const deviceName = sanitizeLabel(hello.deviceName, 'Android Device', 36);
    const model = sanitizeLabel(hello.model, deviceName, 48);
    const appVersion = sanitizeLabel(hello.appVersion, '0.1.0', 16);
    const platform: DevicePlatform = hello.platform === 'android' ? 'android' : 'web-companion';

    if (hello.mode === 'pair') {
      if (!this.pairingSession) {
        this.logger.warn('pairing', 'pair_rejected_no_window', `Pairing attempt while window closed from ${deviceName}`, {
          remoteAddress,
          fingerprint,
        });
        this.sendWire(ws, {
          type: 'error',
          code: 'PAIRING_CLOSED',
          message: 'Pairing mode is not active on Desk Ox host',
        });
        ws.close(4003, 'Pairing closed');
        return null;
      }

      const providedCode = typeof hello.pairingCode === 'string' ? hello.pairingCode.replace(/\s+/g, '') : '';
      const validCode =
        providedCode.length === 6 && constantTimeStringEqual(providedCode, this.pairingSession.pairingCode);

      if (!validCode) {
        this.pairingSession.attemptsUsed += 1;
        this.logger.warn(
          'pairing',
          'invalid_pairing_code',
          `Invalid pairing code attempt (${this.pairingSession.attemptsUsed}/${this.pairingSession.maxAttempts}) from ${deviceName}`,
          { remoteAddress, fingerprint },
        );

        if (this.pairingSession.attemptsUsed >= this.pairingSession.maxAttempts) {
          clearTimeout(this.pairingSession.timer);
          this.pairingSession = null;
          this.logger.warn('pairing', 'pairing_locked', 'Closed pairing window after too many failed attempts');
        }
        this.broadcastSnapshot();
        this.sendWire(ws, { type: 'error', code: 'INVALID_PAIRING_CODE', message: 'Pairing code does not match' });
        ws.close(4003, 'Invalid pairing code');
        return null;
      }
    } else {
      const existing = this.pairedDevices.get(deviceId);
      if (!existing || !constantTimeStringEqual(existing.identityPubKey, hello.identityPubKey)) {
        this.logger.warn(
          'auth',
          'reconnect_rejected_unknown',
          `Rejected reconnect from unpaired or mismatched device (${fingerprint})`,
          { remoteAddress, deviceId },
        );
        this.sendWire(ws, {
          type: 'error',
          code: 'UNPAIRED_DEVICE',
          message: 'Device is not paired with this Desk Ox host',
        });
        ws.close(4001, 'Unpaired device');
        return null;
      }
    }

    const ephemeral = generateEphemeralEcdh();
    const serverNonce = generateNonceBase64(32);
    const sessionKey = deriveSessionKey({
      localEphemeralPrivateKey: ephemeral.privateKey,
      peerEphemeralPublicSpkiBase64: hello.ephemeralPubKey,
      clientNonceBase64: hello.nonce,
      serverNonceBase64: serverNonce,
    });

    const serverTranscript = buildServerTranscript({
      clientNonce: hello.nonce,
      serverNonce,
      clientEphemeralPub: hello.ephemeralPubKey,
      serverEphemeralPub: ephemeral.publicKeySpkiBase64,
      clientIdentityPub: hello.identityPubKey,
    });
    const signature = signTranscriptP1363(this.identity.privateKeyPkcs8Base64, serverTranscript);
    const sasCode = computeSasCode({
      serverIdentityPub: this.identity.publicKeySpkiBase64,
      clientIdentityPub: hello.identityPubKey,
      serverNonce,
      clientNonce: hello.nonce,
    });

    const session: ActiveDeviceSession = {
      ws,
      deviceId,
      deviceName,
      platform,
      model,
      appVersion,
      identityPubKey: hello.identityPubKey,
      fingerprint,
      mode: hello.mode,
      state: 'handshaking',
      remoteAddress,
      ephemeralPrivateKey: ephemeral.privateKey,
      ephemeralPublicSpki: ephemeral.publicKeySpkiBase64,
      clientEphemeralPub: hello.ephemeralPubKey,
      clientNonce: hello.nonce,
      serverNonce,
      sasCode,
      sessionKey,
      sendSeq: 0,
      recvSeq: 0,
      connectedAt: null,
      rttMs: null,
      lastHeartbeatAt: null,
      lastPongAt: Date.now(),
      lastWsPongAt: Date.now(),
      messagesSent: 0,
      messagesReceived: 0,
      lastError: null,
      handshakeStage: 'await_client_auth',
      clearHelloTimeout,
    };

    const serverHello: WireServerHello = {
      type: 'server_hello',
      protocol: DESK_OX_PROTOCOL,
      hostId: this.identity.deviceId,
      hostName: this.settings.hostName,
      identityPubKey: this.identity.publicKeySpkiBase64,
      ephemeralPubKey: ephemeral.publicKeySpkiBase64,
      nonce: serverNonce,
      signature,
      sasCode,
      requiresApproval: hello.mode === 'pair',
    };

    this.sendWire(ws, serverHello);
    return session;
  }

  private processClientAuth(session: ActiveDeviceSession, auth: WireClientAuth): void {
    const clientTranscript = buildClientTranscript({
      serverNonce: session.serverNonce,
      clientNonce: session.clientNonce,
      serverEphemeralPub: session.ephemeralPublicSpki,
      clientEphemeralPub: session.clientEphemeralPub,
      serverIdentityPub: this.identity.publicKeySpkiBase64,
    });

    const verified = verifyTranscriptP1363(session.identityPubKey, clientTranscript, auth.signature);
    if (!verified) {
      this.logger.warn('auth', 'client_sig_invalid', `Invalid ECDSA signature from ${session.deviceName}`, {
        deviceId: session.deviceId,
        remoteAddress: session.remoteAddress,
      });
      this.sendWire(session.ws, {
        type: 'error',
        code: 'AUTH_SIGNATURE_INVALID',
        message: 'Device identity signature verification failed',
      });
      session.ws.close(4001, 'Invalid signature');
      return;
    }

    if (session.mode === 'pair') {
      const requestId = crypto.randomUUID();
      const now = Date.now();
      const expiresAt = new Date(now + APPROVAL_TIMEOUT_MS).toISOString();
      const request: PendingPairingRequest = {
        requestId,
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        platform: session.platform,
        model: session.model,
        appVersion: session.appVersion,
        fingerprint: session.fingerprint,
        sasCode: session.sasCode,
        remoteAddress: session.remoteAddress,
        requestedAt: new Date(now).toISOString(),
        expiresAt,
      };

      const timer = setTimeout(() => {
        if (this.pendingPairings.has(requestId)) {
          this.rejectPairing(requestId, 'Approval timed out on host');
        }
      }, APPROVAL_TIMEOUT_MS);

      session.handshakeStage = 'await_approval';
      session.state = 'awaiting_approval';
      session.requestId = requestId;
      this.pendingPairings.set(requestId, { request, session, timer });

      this.sendWire(session.ws, {
        type: 'pair_pending',
        requestId,
        sasCode: session.sasCode,
        expiresAt,
      });

      this.logger.info(
        'pairing',
        'awaiting_approval',
        `Awaiting host approval for ${session.deviceName} (SAS ${session.sasCode})`,
        { deviceId: session.deviceId, platform: session.platform },
      );

      this.broadcastSnapshot();
      return;
    }

    // Authenticated reconnect
    const record = this.pairedDevices.get(session.deviceId);
    if (!record) {
      session.ws.close(4001, 'Device record missing');
      return;
    }

    const previous = this.activeSessions.get(session.deviceId);
    if (previous && previous !== session) {
      previous.ws.close(4000, 'Replaced by reconnect');
    }

    const nowIso = new Date().toISOString();
    record.lastSeen = nowIso;
    record.deviceName = session.deviceName;
    record.appVersion = session.appVersion;
    this.store.savePairedDevices(Array.from(this.pairedDevices.values()));

    const nowMs = Date.now();
    session.handshakeStage = 'authenticated';
    session.state = 'connected';
    session.connectedAt = nowIso;
    session.lastPongAt = nowMs;
    session.lastWsPongAt = nowMs;
    session.lastError = null;
    session.clearHelloTimeout?.();
    this.lastKnownError.delete(session.deviceId);
    this.activeSessions.set(session.deviceId, session);

    this.sendEncrypted(session, {
      kind: 'auth_ok',
      hostId: this.identity.deviceId,
      hostName: this.settings.hostName,
      paired: true,
      reconnected: true,
      serverTime: nowIso,
    });

    this.pushMessage({
      id: crypto.randomUUID(),
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      direction: 'inbound',
      channel: 'system',
      text: 'Reconnected automatically over encrypted Wi-Fi',
      timestamp: nowIso,
      encrypted: true,
    });

    this.logger.info(
      'connection',
      'device_reconnected',
      `Authenticated auto-reconnect from ${session.deviceName}`,
      { deviceId: session.deviceId, remoteAddress: session.remoteAddress },
    );
    this.broadcastSnapshot();
  }

  private processEncryptedFrame(session: ActiveDeviceSession, envelope: WireEncryptedEnvelope): void {
    if (typeof envelope.seq !== 'number' || !Number.isInteger(envelope.seq) || envelope.seq <= session.recvSeq) {
      this.logger.warn('security', 'replay_rejected', `Rejected out-of-order or replayed frame from ${session.deviceName}`, {
        deviceId: session.deviceId,
        seq: envelope.seq,
        lastSeq: session.recvSeq,
      });
      return;
    }

    const payload = decryptEnvelope<AppPayload>(session.sessionKey, 'c2s', envelope);
    session.recvSeq = envelope.seq;
    session.lastPongAt = Date.now();

    const record = this.pairedDevices.get(session.deviceId);
    if (record) {
      record.lastSeen = new Date().toISOString();
    }

    if (payload.kind === 'ping') {
      this.sendEncrypted(session, {
        kind: 'pong',
        id: payload.id,
        echoSentAt: payload.sentAt,
        respondedAt: Date.now(),
      });
      return;
    }

    if (payload.kind === 'pong') {
      const rtt = Math.max(0, Date.now() - payload.echoSentAt);
      session.rttMs = rtt;
      session.lastHeartbeatAt = new Date().toISOString();
      this.broadcastSnapshot();
      return;
    }

    if (payload.kind === 'chat') {
      const cleanText = sanitizeLabel(payload.text, '', 1000);
      if (!cleanText) return;
      session.messagesReceived += 1;
      const nowIso = new Date().toISOString();
      this.sendEncrypted(session, {
        kind: 'chat_ack',
        id: payload.id,
        receivedAt: nowIso,
      });
      this.pushMessage({
        id: payload.id,
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        direction: 'inbound',
        channel: 'text',
        text: cleanText,
        timestamp: nowIso,
        encrypted: true,
      });
      this.logger.info('messaging', 'message_received', `Received encrypted message from ${session.deviceName}`, {
        deviceId: session.deviceId,
        bytes: Buffer.byteLength(cleanText, 'utf8'),
      });
      this.broadcastSnapshot();
      return;
    }

    if (payload.kind === 'disconnect') {
      this.logger.info('connection', 'client_disconnect', `${session.deviceName} requested disconnect: ${payload.reason}`, {
        deviceId: session.deviceId,
      });
      session.ws.close(1000, 'Client disconnect');
    }
  }
}

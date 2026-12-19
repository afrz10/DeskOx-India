import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  computeIdentityFingerprint,
  generateIdentityKeyPair,
  type IdentityKeyPair,
} from './crypto.ts';
import type { PairedDeviceRecord, ServiceSettings } from './types.ts';

export function resolveDataDir(): string {
  if (process.env.DESK_OX_DATA_DIR && process.env.DESK_OX_DATA_DIR.trim().length > 0) {
    return path.resolve(process.env.DESK_OX_DATA_DIR);
  }
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return path.join(process.env.LOCALAPPDATA, 'DeskOx');
  }
  return path.join(os.homedir(), '.desk-ox');
}

function atomicWriteJson(filePath: string, data: unknown, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  fs.renameSync(tempPath, filePath);
  if (mode !== undefined && process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, mode);
    } catch {
      // Ignore chmod errors on virtual filesystems
    }
  }
}

export class DeskOxStore {
  readonly dataDir: string;
  private readonly identityPath: string;
  private readonly devicesPath: string;
  private readonly settingsPath: string;

  constructor(dataDir: string = resolveDataDir()) {
    this.dataDir = dataDir;
    this.identityPath = path.join(dataDir, 'identity.json');
    this.devicesPath = path.join(dataDir, 'paired-devices.json');
    this.settingsPath = path.join(dataDir, 'settings.json');
    fs.mkdirSync(dataDir, { recursive: true });
  }

  loadOrCreateIdentity(): { identity: IdentityKeyPair; created: boolean } {
    try {
      if (fs.existsSync(this.identityPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.identityPath, 'utf8')) as Partial<IdentityKeyPair>;
        if (parsed.privateKeyPkcs8Base64 && parsed.publicKeySpkiBase64) {
          const { deviceId, fingerprint } = computeIdentityFingerprint(parsed.publicKeySpkiBase64);
          return {
            identity: {
              privateKeyPkcs8Base64: parsed.privateKeyPkcs8Base64,
              publicKeySpkiBase64: parsed.publicKeySpkiBase64,
              deviceId,
              fingerprint,
            },
            created: false,
          };
        }
      }
    } catch {
      // Fall through to regenerate corrupt identity file
    }

    const identity = generateIdentityKeyPair();
    atomicWriteJson(this.identityPath, identity, 0o600);
    return { identity, created: true };
  }

  loadPairedDevices(): PairedDeviceRecord[] {
    try {
      if (!fs.existsSync(this.devicesPath)) return [];
      const parsed = JSON.parse(fs.readFileSync(this.devicesPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (d): d is PairedDeviceRecord =>
          Boolean(d && typeof d.deviceId === 'string' && typeof d.identityPubKey === 'string'),
      );
    } catch {
      return [];
    }
  }

  savePairedDevices(devices: PairedDeviceRecord[]): void {
    atomicWriteJson(this.devicesPath, devices, 0o600);
  }

  loadSettings(): ServiceSettings {
    const defaultHost = `DeskOx-${os.hostname().slice(0, 18)}`;
    const defaults: ServiceSettings = {
      hostName: defaultHost,
      pairingWindowSeconds: 180,
      requireManualApproval: true,
      preferredTransport: 'wifi',
      heartbeatIntervalMs: 5000,
      autoStartConfigured: false,
    };

    try {
      if (!fs.existsSync(this.settingsPath)) {
        atomicWriteJson(this.settingsPath, defaults);
        return defaults;
      }
      const parsed = JSON.parse(fs.readFileSync(this.settingsPath, 'utf8')) as Partial<ServiceSettings>;
      return {
        hostName:
          typeof parsed.hostName === 'string' && parsed.hostName.trim().length > 0
            ? parsed.hostName.trim().slice(0, 32)
            : defaults.hostName,
        pairingWindowSeconds:
          typeof parsed.pairingWindowSeconds === 'number' &&
          parsed.pairingWindowSeconds >= 60 &&
          parsed.pairingWindowSeconds <= 600
            ? Math.round(parsed.pairingWindowSeconds)
            : defaults.pairingWindowSeconds,
        // Manual approval is strictly enforced for security
        requireManualApproval: true,
        preferredTransport:
          parsed.preferredTransport === 'usb' || parsed.preferredTransport === 'bluetooth'
            ? parsed.preferredTransport
            : 'wifi',
        heartbeatIntervalMs:
          typeof parsed.heartbeatIntervalMs === 'number' &&
          parsed.heartbeatIntervalMs >= 2000 &&
          parsed.heartbeatIntervalMs <= 30000
            ? Math.round(parsed.heartbeatIntervalMs)
            : defaults.heartbeatIntervalMs,
        autoStartConfigured: Boolean(parsed.autoStartConfigured),
      };
    } catch {
      return defaults;
    }
  }

  saveSettings(settings: ServiceSettings): void {
    atomicWriteJson(this.settingsPath, { ...settings, requireManualApproval: true });
  }
}

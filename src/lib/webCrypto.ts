/**
 * Browser Web Crypto implementation of Desk Ox Wire Protocol v1 (deskox/1).
 * Byte-for-byte compatible with service/src/crypto.ts (Node.js) and Android DeskOxCrypto.kt.
 */

import type { WireEncryptedEnvelope } from '../../service/src/types';

export interface StoredClientIdentity {
  deviceId: string;
  fingerprint: string;
  publicKeySpkiBase64: string;
  privateKeyJwk: JsonWebKey;
}

const STORAGE_IDENTITY_KEY = 'deskox_companion_identity_v1';

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

export async function computeFingerprint(spkiBase64: string): Promise<{
  deviceId: string;
  fingerprint: string;
}> {
  const spki = base64ToBytes(spkiBase64);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(spki)));
  const hex = bytesToHex(digest);
  return {
    deviceId: hex.slice(0, 16).toLowerCase(),
    fingerprint: `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`,
  };
}

export async function loadOrCreateClientIdentity(): Promise<{
  identity: StoredClientIdentity;
  privateKey: CryptoKey;
}> {
  try {
    const raw = localStorage.getItem(STORAGE_IDENTITY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredClientIdentity;
      if (parsed.privateKeyJwk && parsed.publicKeySpkiBase64) {
        const privateKey = await crypto.subtle.importKey(
          'jwk',
          parsed.privateKeyJwk,
          { name: 'ECDSA', namedCurve: 'P-256' },
          true,
          ['sign'],
        );
        return { identity: parsed, privateKey };
      }
    }
  } catch {
    // Regenerate on storage failure
  }

  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keyPair.publicKey));
  const publicKeySpkiBase64 = bytesToBase64(spki);
  const privateKeyJwk = await crypto.subtle.exportKey('jwk', keyPair.privateKey);
  const { deviceId, fingerprint } = await computeFingerprint(publicKeySpkiBase64);

  const identity: StoredClientIdentity = {
    deviceId,
    fingerprint,
    publicKeySpkiBase64,
    privateKeyJwk,
  };
  localStorage.setItem(STORAGE_IDENTITY_KEY, JSON.stringify(identity));
  return { identity, privateKey: keyPair.privateKey };
}

export function clearClientIdentity(): void {
  localStorage.removeItem(STORAGE_IDENTITY_KEY);
}

export async function generateEphemeralEcdh(): Promise<{
  privateKey: CryptoKey;
  publicKeySpkiBase64: string;
}> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
  return {
    privateKey: kp.privateKey,
    publicKeySpkiBase64: bytesToBase64(spki),
  };
}

export function generateNonceBase64(length = 32): string {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return bytesToBase64(buf);
}

export function buildServerTranscript(params: {
  clientNonce: string;
  serverNonce: string;
  clientEphemeralPub: string;
  serverEphemeralPub: string;
  clientIdentityPub: string;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      'deskox-v1-server',
      params.clientNonce,
      params.serverNonce,
      params.clientEphemeralPub,
      params.serverEphemeralPub,
      params.clientIdentityPub,
    ].join('|'),
  );
}

export function buildClientTranscript(params: {
  serverNonce: string;
  clientNonce: string;
  serverEphemeralPub: string;
  clientEphemeralPub: string;
  serverIdentityPub: string;
}): Uint8Array {
  return new TextEncoder().encode(
    [
      'deskox-v1-client',
      params.serverNonce,
      params.clientNonce,
      params.serverEphemeralPub,
      params.clientEphemeralPub,
      params.serverIdentityPub,
    ].join('|'),
  );
}

export async function signTranscript(privateKey: CryptoKey, transcript: Uint8Array): Promise<string> {
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      toArrayBuffer(transcript),
    ),
  );
  return bytesToBase64(sig);
}

export async function verifyTranscript(
  publicKeySpkiBase64: string,
  transcript: Uint8Array,
  signatureBase64: string,
): Promise<boolean> {
  try {
    const pubKey = await crypto.subtle.importKey(
      'spki',
      toArrayBuffer(base64ToBytes(publicKeySpkiBase64)),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pubKey,
      toArrayBuffer(base64ToBytes(signatureBase64)),
      toArrayBuffer(transcript),
    );
  } catch {
    return false;
  }
}

export async function deriveSessionAesKey(params: {
  localEphemeralPrivateKey: CryptoKey;
  peerEphemeralPublicSpkiBase64: string;
  clientNonceBase64: string;
  serverNonceBase64: string;
}): Promise<CryptoKey> {
  const peerPub = await crypto.subtle.importKey(
    'spki',
    toArrayBuffer(base64ToBytes(params.peerEphemeralPublicSpkiBase64)),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );

  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerPub },
    params.localEphemeralPrivateKey,
    256,
  );

  const cNonce = base64ToBytes(params.clientNonceBase64);
  const sNonce = base64ToBytes(params.serverNonceBase64);
  const combinedNonces = new Uint8Array(cNonce.length + sNonce.length);
  combinedNonces.set(cNonce, 0);
  combinedNonces.set(sNonce, cNonce.length);
  const salt = new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(combinedNonces)));

  const hkdfKey = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(new TextEncoder().encode('deskox-v1-session-key')),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function computeSasCode(params: {
  serverIdentityPub: string;
  clientIdentityPub: string;
  serverNonce: string;
  clientNonce: string;
}): Promise<string> {
  const material = new TextEncoder().encode(
    [
      'deskox-v1-sas',
      params.serverIdentityPub,
      params.clientIdentityPub,
      params.serverNonce,
      params.clientNonce,
    ].join('|'),
  );
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(material)));
  const view = new DataView(digest.buffer);
  const num = view.getUint32(0, false) % 1_000_000;
  const padded = num.toString().padStart(6, '0');
  return `${padded.slice(0, 3)} ${padded.slice(3, 6)}`;
}

export async function encryptEnvelope(
  sessionKey: CryptoKey,
  direction: 'c2s' | 's2c',
  seq: number,
  payload: unknown,
): Promise<WireEncryptedEnvelope> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const aad = new TextEncoder().encode(`deskox/1|${direction}|${seq}`);
  const plaintext = new TextEncoder().encode(JSON.stringify(payload));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      sessionKey,
      toArrayBuffer(plaintext),
    ),
  );
  return {
    type: 'enc',
    seq,
    iv: bytesToBase64(iv),
    ct: bytesToBase64(ct),
  };
}

export async function decryptEnvelope<T>(
  sessionKey: CryptoKey,
  direction: 'c2s' | 's2c',
  envelope: WireEncryptedEnvelope,
): Promise<T> {
  const iv = base64ToBytes(envelope.iv);
  const ct = base64ToBytes(envelope.ct);
  const aad = new TextEncoder().encode(`deskox/1|${direction}|${envelope.seq}`);
  const pt = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(iv), additionalData: toArrayBuffer(aad) },
      sessionKey,
      toArrayBuffer(ct),
    ),
  );
  return JSON.parse(new TextDecoder().decode(pt)) as T;
}

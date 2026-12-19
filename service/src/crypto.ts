import crypto from 'node:crypto';
import type { WireEncryptedEnvelope } from './types.ts';

export interface IdentityKeyPair {
  privateKeyPkcs8Base64: string;
  publicKeySpkiBase64: string;
  deviceId: string;
  fingerprint: string;
}

export function generateIdentityKeyPair(): IdentityKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  const publicKeySpkiBase64 = pubDer.toString('base64');
  const privateKeyPkcs8Base64 = privDer.toString('base64');
  const { deviceId, fingerprint } = computeIdentityFingerprint(publicKeySpkiBase64);
  return {
    privateKeyPkcs8Base64,
    publicKeySpkiBase64,
    deviceId,
    fingerprint,
  };
}

export function computeIdentityFingerprint(publicKeySpkiBase64: string): {
  deviceId: string;
  fingerprint: string;
} {
  const spkiBytes = Buffer.from(publicKeySpkiBase64, 'base64');
  const hex = crypto.createHash('sha256').update(spkiBytes).digest('hex').toUpperCase();
  const deviceId = hex.slice(0, 16).toLowerCase();
  const fingerprint = `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
  return { deviceId, fingerprint };
}

export function generateEphemeralEcdh(): {
  privateKey: crypto.KeyObject;
  publicKeySpkiBase64: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  return {
    privateKey,
    publicKeySpkiBase64: pubDer.toString('base64'),
  };
}

export function generateNonceBase64(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64');
}

export function generatePairingCode(): string {
  const num = crypto.randomInt(0, 1_000_000);
  return num.toString().padStart(6, '0');
}

export function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Still run a dummy comparison to avoid trivial early-exit timing leak
    const dummy = Buffer.alloc(bufA.length);
    crypto.timingSafeEqual(bufA, dummy);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export function importEcPublicKeySpki(spkiBase64: string): crypto.KeyObject {
  const der = Buffer.from(spkiBase64, 'base64');
  if (der.length < 60 || der.length > 200) {
    throw new Error('Invalid EC P-256 public key length');
  }
  const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  if (key.asymmetricKeyType !== 'ec') {
    throw new Error('Expected EC public key');
  }
  const curve = key.asymmetricKeyDetails?.namedCurve;
  if (curve !== 'prime256v1' && curve !== 'P-256') {
    throw new Error(`Unsupported EC curve: ${String(curve)}`);
  }
  return key;
}

export function importEcPrivateKeyPkcs8(pkcs8Base64: string): crypto.KeyObject {
  const der = Buffer.from(pkcs8Base64, 'base64');
  return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
}

export function buildServerTranscript(params: {
  clientNonce: string;
  serverNonce: string;
  clientEphemeralPub: string;
  serverEphemeralPub: string;
  clientIdentityPub: string;
}): Buffer {
  return Buffer.from(
    [
      'deskox-v1-server',
      params.clientNonce,
      params.serverNonce,
      params.clientEphemeralPub,
      params.serverEphemeralPub,
      params.clientIdentityPub,
    ].join('|'),
    'utf8',
  );
}

export function buildClientTranscript(params: {
  serverNonce: string;
  clientNonce: string;
  serverEphemeralPub: string;
  clientEphemeralPub: string;
  serverIdentityPub: string;
}): Buffer {
  return Buffer.from(
    [
      'deskox-v1-client',
      params.serverNonce,
      params.clientNonce,
      params.serverEphemeralPub,
      params.clientEphemeralPub,
      params.serverIdentityPub,
    ].join('|'),
    'utf8',
  );
}

export function signTranscriptP1363(
  privateKeyPkcs8Base64: string,
  transcript: Buffer,
): string {
  const privKey = importEcPrivateKeyPkcs8(privateKeyPkcs8Base64);
  const sig = crypto.sign('sha256', transcript, {
    key: privKey,
    dsaEncoding: 'ieee-p1363',
  });
  return sig.toString('base64');
}

export function verifyTranscriptP1363(
  publicKeySpkiBase64: string,
  transcript: Buffer,
  signatureBase64: string,
): boolean {
  try {
    const pubKey = importEcPublicKeySpki(publicKeySpkiBase64);
    const sig = Buffer.from(signatureBase64, 'base64');
    if (sig.length !== 64) return false;
    return crypto.verify(
      'sha256',
      transcript,
      { key: pubKey, dsaEncoding: 'ieee-p1363' },
      sig,
    );
  } catch {
    return false;
  }
}

export function deriveSessionKey(params: {
  localEphemeralPrivateKey: crypto.KeyObject;
  peerEphemeralPublicSpkiBase64: string;
  clientNonceBase64: string;
  serverNonceBase64: string;
}): Buffer {
  const peerKey = importEcPublicKeySpki(params.peerEphemeralPublicSpkiBase64);
  const sharedSecret = crypto.diffieHellman({
    privateKey: params.localEphemeralPrivateKey,
    publicKey: peerKey,
  });

  const salt = crypto
    .createHash('sha256')
    .update(Buffer.from(params.clientNonceBase64, 'base64'))
    .update(Buffer.from(params.serverNonceBase64, 'base64'))
    .digest();

  const derived = crypto.hkdfSync(
    'sha256',
    sharedSecret,
    salt,
    Buffer.from('deskox-v1-session-key', 'utf8'),
    32,
  );
  return Buffer.from(derived);
}

export function computeSasCode(params: {
  serverIdentityPub: string;
  clientIdentityPub: string;
  serverNonce: string;
  clientNonce: string;
}): string {
  const material = [
    'deskox-v1-sas',
    params.serverIdentityPub,
    params.clientIdentityPub,
    params.serverNonce,
    params.clientNonce,
  ].join('|');
  const digest = crypto.createHash('sha256').update(material, 'utf8').digest();
  const num = digest.readUInt32BE(0) % 1_000_000;
  const padded = num.toString().padStart(6, '0');
  return `${padded.slice(0, 3)} ${padded.slice(3, 6)}`;
}

export function encryptEnvelope(
  sessionKey: Buffer,
  direction: 's2c' | 'c2s',
  seq: number,
  payload: unknown,
): WireEncryptedEnvelope {
  const iv = crypto.randomBytes(12);
  const aad = Buffer.from(`deskox/1|${direction}|${seq}`, 'utf8');
  const cipher = crypto.createCipheriv('aes-256-gcm', sessionKey, iv);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    type: 'enc',
    seq,
    iv: iv.toString('base64'),
    ct: Buffer.concat([encrypted, tag]).toString('base64'),
  };
}

export function decryptEnvelope<T>(
  sessionKey: Buffer,
  direction: 's2c' | 'c2s',
  envelope: WireEncryptedEnvelope,
): T {
  const iv = Buffer.from(envelope.iv, 'base64');
  const ctAndTag = Buffer.from(envelope.ct, 'base64');
  if (iv.length !== 12 || ctAndTag.length < 16) {
    throw new Error('Malformed encrypted envelope');
  }
  const ciphertext = ctAndTag.subarray(0, ctAndTag.length - 16);
  const tag = ctAndTag.subarray(ctAndTag.length - 16);
  const aad = Buffer.from(`deskox/1|${direction}|${envelope.seq}`, 'utf8');
  const decipher = crypto.createDecipheriv('aes-256-gcm', sessionKey, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return JSON.parse(plaintext.toString('utf8')) as T;
}

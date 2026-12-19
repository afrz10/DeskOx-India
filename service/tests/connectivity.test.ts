/**
 * Automated diagnostic test suite for Desk Ox Wi-Fi connectivity (deskox/1).
 * Spawns the real headless background service (service/src/standalone.ts) on TCP 44700 + UDP 44701
 * with an isolated temporary data directory and exercises every protocol and lifecycle path.
 *
 * Run with: npm run test:connectivity
 */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import {
  buildClientTranscript,
  buildServerTranscript,
  computeIdentityFingerprint,
  computeSasCode,
  decryptEnvelope,
  deriveSessionKey,
  encryptEnvelope,
  generateEphemeralEcdh,
  generateIdentityKeyPair,
  generateNonceBase64,
  signTranscriptP1363,
  verifyTranscriptP1363,
} from '../src/crypto.ts';
import type { AppPayload, HostSnapshot, WireEncryptedEnvelope, WireFrame } from '../src/types.ts';

const TCP_PORT = Number(process.env.TEST_TCP_PORT ?? 44700);
const UDP_PORT = Number(process.env.TEST_UDP_PORT ?? 44701);
const BASE_HTTP = `http://127.0.0.1:${TCP_PORT}`;
const WS_DEVICE = `ws://127.0.0.1:${TCP_PORT}/ws/device`;
const TSX_CLI = path.resolve('node_modules/tsx/dist/cli.mjs');
const STANDALONE_ENTRY = path.resolve('service/src/standalone.ts');

interface TestResult {
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

const results: TestResult[] = [];

async function runTest(name: string, fn: () => Promise<string>): Promise<void> {
  const start = Date.now();
  try {
    const detail = await fn();
    const durationMs = Date.now() - start;
    results.push({ name, passed: true, detail, durationMs });
    console.log(`PASS  ${name} (${durationMs}ms) — ${detail}`);
  } catch (err) {
    const durationMs = Date.now() - start;
    const message = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, detail: message, durationMs });
    console.error(`FAIL  ${name} (${durationMs}ms) — ${message}`);
    throw err;
  }
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null | false | undefined>,
  timeoutMs = 8000,
  intervalMs = 80,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const suffix = lastErr ? ` (last error: ${lastErr instanceof Error ? lastErr.message : String(lastErr)})` : '';
  throw new Error(`Timed out waiting for ${label}${suffix}`);
}

async function httpJson<T>(urlPath: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${BASE_HTTP}${urlPath}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

function startService(dataDir: string, extraEnv?: Record<string, string>): ChildProcess {
  const proc = spawn(process.execPath, [TSX_CLI, STANDALONE_ENTRY, '--port', String(TCP_PORT), '--discovery-port', String(UDP_PORT)], {
    env: {
      ...process.env,
      DESK_OX_DATA_DIR: dataDir,
      DESK_OX_BIND: '0.0.0.0',
      DESK_OX_HEARTBEAT_INTERVAL_MS: '600',
      DESK_OX_HEARTBEAT_TIMEOUT_MS: '2200',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stderr?.on('data', (chunk) => {
    const line = chunk.toString('utf8').trim();
    if (line) console.error(`[service stderr] ${line}`);
  });
  return proc;
}

async function stopService(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const killTimer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Already gone
      }
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(killTimer);
      resolve();
    });
    proc.kill('SIGTERM');
  });
}

async function udpDiscover(timeoutMs = 1500): Promise<{
  type: string;
  protocol: string;
  hostId: string;
  hostName: string;
  fingerprint: string;
  port: number;
  path: string;
}> {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`No UDP discovery reply on port ${UDP_PORT} within ${timeoutMs}ms`));
    }, timeoutMs);

    socket.on('error', (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });

    socket.on('message', (msg) => {
      clearTimeout(timer);
      socket.close();
      resolve(JSON.parse(msg.toString('utf8')));
    });

    socket.bind(0, '0.0.0.0', () => {
      socket.send(Buffer.from('DESK_OX_DISCOVER_V1', 'utf8'), UDP_PORT, '127.0.0.1');
    });
  });
}

interface CompanionSession {
  ws: WebSocket;
  sessionKey: Buffer;
  sendSeq: number;
  recvSeq: number;
  hostId: string;
  hostName: string;
  hostFingerprint: string;
  hostIdentityPubKey: string;
  sasCode: string;
  sendEncrypted: (payload: AppPayload) => WireEncryptedEnvelope;
  waitPayload: <T extends AppPayload>(predicate: (p: AppPayload) => boolean, timeoutMs?: number) => Promise<T>;
  receivedPayloads: AppPayload[];
  closeEvent: Promise<{ code: number; reason: string }>;
  autoPong: boolean;
}

async function performHandshake(options: {
  identity: ReturnType<typeof generateIdentityKeyPair>;
  mode: 'pair' | 'reconnect';
  pairingCode?: string;
  expectedHostPub?: string;
  autoPong?: boolean;
  onPending?: (info: { requestId: string; sasCode: string }) => Promise<void>;
}): Promise<{ session?: CompanionSession; error?: { code: string; message: string }; closeCode?: number }> {
  const ws = new WebSocket(WS_DEVICE);
  const ephemeral = generateEphemeralEcdh();
  const clientNonce = generateNonceBase64(32);

  let sessionKey: Buffer | null = null;
  let hostId = '';
  let hostName = '';
  let hostFingerprint = '';
  let hostIdentityPubKey = '';
  let sasCode = '';
  let sendSeq = 0;
  let recvSeq = 0;
  let autoPong = options.autoPong ?? true;
  const receivedPayloads: AppPayload[] = [];
  const waiters: Array<{ predicate: (p: AppPayload) => boolean; resolve: (p: AppPayload) => void }> = [];

  let resolveClose!: (ev: { code: number; reason: string }) => void;
  const closeEvent = new Promise<{ code: number; reason: string }>((r) => {
    resolveClose = r;
  });

  const sendEncrypted = (payload: AppPayload): WireEncryptedEnvelope => {
    assert.ok(sessionKey, 'Session key not derived');
    sendSeq += 1;
    const env = encryptEnvelope(sessionKey, 'c2s', sendSeq, payload);
    ws.send(JSON.stringify(env));
    return env;
  };

  const waitPayload = <T extends AppPayload>(
    predicate: (p: AppPayload) => boolean,
    timeoutMs = 6000,
  ): Promise<T> => {
    const existing = receivedPayloads.find(predicate);
    if (existing) return Promise.resolve(existing as T);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for encrypted payload`));
      }, timeoutMs);
      waiters.push({
        predicate,
        resolve: (p) => {
          clearTimeout(timer);
          resolve(p as T);
        },
      });
    });
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (val: { session?: CompanionSession; error?: { code: string; message: string }; closeCode?: number }) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          type: 'hello',
          protocol: 'deskox/1',
          mode: options.mode,
          deviceId: options.identity.deviceId,
          deviceName: 'Test Android Companion',
          platform: 'android',
          model: 'DeskOx Diagnostic Client',
          appVersion: '0.1.0',
          identityPubKey: options.identity.publicKeySpkiBase64,
          ephemeralPubKey: ephemeral.publicKeySpkiBase64,
          nonce: clientNonce,
          ...(options.pairingCode ? { pairingCode: options.pairingCode } : {}),
        }),
      );
    });

    ws.on('message', async (data) => {
      try {
        const frame = JSON.parse(data.toString('utf8')) as WireFrame;
        if (frame.type === 'error') {
          finish({ error: { code: frame.code, message: frame.message } });
          return;
        }
        if (frame.type === 'server_hello') {
          if (options.expectedHostPub) {
            assert.equal(frame.identityPubKey, options.expectedHostPub, 'Host identity key changed!');
          }
          const serverTranscript = buildServerTranscript({
            clientNonce,
            serverNonce: frame.nonce,
            clientEphemeralPub: ephemeral.publicKeySpkiBase64,
            serverEphemeralPub: frame.ephemeralPubKey,
            clientIdentityPub: options.identity.publicKeySpkiBase64,
          });
          assert.equal(
            verifyTranscriptP1363(frame.identityPubKey, serverTranscript, frame.signature),
            true,
            'Server ECDSA signature verification failed',
          );
          sasCode = computeSasCode({
            serverIdentityPub: frame.identityPubKey,
            clientIdentityPub: options.identity.publicKeySpkiBase64,
            serverNonce: frame.nonce,
            clientNonce,
          });
          assert.equal(sasCode, frame.sasCode, 'SAS code mismatch between client and host');

          sessionKey = deriveSessionKey({
            localEphemeralPrivateKey: ephemeral.privateKey,
            peerEphemeralPublicSpkiBase64: frame.ephemeralPubKey,
            clientNonceBase64: clientNonce,
            serverNonceBase64: frame.nonce,
          });

          hostId = frame.hostId;
          hostName = frame.hostName;
          hostIdentityPubKey = frame.identityPubKey;
          hostFingerprint = computeIdentityFingerprint(frame.identityPubKey).fingerprint;

          const clientTranscript = buildClientTranscript({
            serverNonce: frame.nonce,
            clientNonce,
            serverEphemeralPub: frame.ephemeralPubKey,
            clientEphemeralPub: ephemeral.publicKeySpkiBase64,
            serverIdentityPub: frame.identityPubKey,
          });
          const signature = signTranscriptP1363(options.identity.privateKeyPkcs8Base64, clientTranscript);
          ws.send(JSON.stringify({ type: 'client_auth', signature }));
          return;
        }

        if (frame.type === 'pair_pending') {
          assert.equal(frame.sasCode, sasCode, 'pair_pending SAS code mismatch');
          if (options.onPending) {
            await options.onPending({ requestId: frame.requestId, sasCode: frame.sasCode });
          }
          return;
        }

        if (frame.type === 'enc') {
          assert.ok(sessionKey, 'Received enc frame before sessionKey');
          assert.ok(frame.seq > recvSeq, `Server sent out-of-order seq ${frame.seq} <= ${recvSeq}`);
          const payload = decryptEnvelope<AppPayload>(sessionKey, 's2c', frame);
          recvSeq = frame.seq;
          receivedPayloads.push(payload);

          if (payload.kind === 'ping' && autoPong) {
            sendEncrypted({
              kind: 'pong',
              id: payload.id,
              echoSentAt: payload.sentAt,
              respondedAt: Date.now(),
            });
          }

          if (payload.kind === 'auth_ok') {
            finish({
              session: {
                ws,
                sessionKey,
                get sendSeq() {
                  return sendSeq;
                },
                get recvSeq() {
                  return recvSeq;
                },
                hostId,
                hostName,
                hostFingerprint,
                hostIdentityPubKey,
                sasCode,
                sendEncrypted,
                waitPayload,
                receivedPayloads,
                closeEvent,
                get autoPong() {
                  return autoPong;
                },
                set autoPong(v: boolean) {
                  autoPong = v;
                },
              },
            });
          }

          for (let i = waiters.length - 1; i >= 0; i -= 1) {
            if (waiters[i].predicate(payload)) {
              const [w] = waiters.splice(i, 1);
              w.resolve(payload);
            }
          }
        }
      } catch (err) {
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    });

    ws.on('close', (code, reason) => {
      resolveClose({ code, reason: reason.toString('utf8') });
      if (!settled) {
        finish({ closeCode: code });
      }
    });

    ws.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function main() {
  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskox-diag-'));
  let proc: ChildProcess | null = null;
  let originalHostFingerprint = '';
  const deviceIdentity = generateIdentityKeyPair();
  const rogueIdentity = generateIdentityKeyPair();

  try {
    proc = startService(tempDataDir);

    await runTest('1. Standalone Windows service starts independently on TCP 44700', async () => {
      const health = await waitFor('GET /api/health', async () => {
        const res = await httpJson<{
          ok: boolean;
          protocol: string;
          listenPort: number;
          discoveryActive: boolean;
          discoveryPort: number;
          lanAddresses: string[];
        }>('/api/health');
        return res.status === 200 && res.body.ok && res.body.discoveryActive ? res.body : null;
      });
      assert.equal(health.protocol, 'deskox/1');
      assert.equal(health.listenPort, TCP_PORT);
      assert.equal(health.discoveryPort, UDP_PORT);

      const disc = await httpJson<{ hostId: string; hostFingerprint: string; wsPath: string }>('/api/discovery');
      assert.equal(disc.status, 200);
      assert.equal(disc.body.wsPath, '/ws/device');
      originalHostFingerprint = disc.body.hostFingerprint;

      return `TCP ${TCP_PORT}, UDP ${UDP_PORT}, LAN IPs: [${health.lanAddresses.join(', ') || 'loopback-only'}]`;
    });

    await runTest('2. UDP LAN discovery on port 44701 returns live host info', async () => {
      const reply1 = await udpDiscover();
      assert.equal(reply1.type, 'DESK_OX_HOST_V1');
      assert.equal(reply1.protocol, 'deskox/1');
      assert.equal(reply1.port, TCP_PORT);
      assert.equal(reply1.fingerprint, originalHostFingerprint);

      const renamed = `DeskOx-Test-${crypto.randomBytes(2).toString('hex')}`;
      const patch = await httpJson<{ hostName: string }>('/api/host/settings', {
        method: 'PATCH',
        body: JSON.stringify({ hostName: renamed }),
      });
      assert.equal(patch.status, 200);
      assert.equal(patch.body.hostName, renamed);

      const reply2 = await udpDiscover();
      assert.equal(reply2.hostName, renamed, 'UDP discovery returned stale hostName after rename');
      return `Discovered ${reply2.hostName} (${reply2.fingerprint})`;
    });

    await runTest('3. Incorrect pairing code rejected and 5-attempt lockout enforced', async () => {
      const started = await httpJson<{ active: boolean; pairingCode: string }>('/api/host/pairing/start', {
        method: 'POST',
      });
      assert.equal(started.body.active, true);
      const wrongCode = started.body.pairingCode === '000000' ? '111111' : '000000';

      for (let i = 1; i <= 5; i += 1) {
        const res = await performHandshake({
          identity: rogueIdentity,
          mode: 'pair',
          pairingCode: wrongCode,
        });
        assert.equal(res.error?.code, 'INVALID_PAIRING_CODE');
      }

      const snap = await httpJson<HostSnapshot>('/api/host/snapshot');
      assert.equal(snap.body.pairingSession.active, false, 'Pairing window should auto-close after 5 bad attempts');
      return '5/5 bad codes rejected; pairing window locked automatically';
    });

    await runTest('4. Unpaired device reconnect rejected', async () => {
      const res = await performHandshake({
        identity: rogueIdentity,
        mode: 'reconnect',
      });
      assert.equal(res.error?.code, 'UNPAIRED_DEVICE');
      return 'Rejected with UNPAIRED_DEVICE';
    });

    let activeSession!: CompanionSession;
    await runTest('5. Secure deskox/1 pairing succeeds with matching SAS and host approval', async () => {
      const started = await httpJson<{ active: boolean; pairingCode: string }>('/api/host/pairing/start', {
        method: 'POST',
      });
      assert.equal(started.body.active, true);

      const res = await performHandshake({
        identity: deviceIdentity,
        mode: 'pair',
        pairingCode: started.body.pairingCode,
        onPending: async ({ requestId, sasCode }) => {
          const snap = await httpJson<HostSnapshot>('/api/host/snapshot');
          const pending = snap.body.pendingPairings.find((p) => p.requestId === requestId);
          assert.ok(pending, 'Pending pairing request missing from host snapshot');
          assert.equal(pending.sasCode, sasCode, 'SAS code mismatch on host');
          const approve = await httpJson<{ ok: boolean }>(`/api/host/pairing/${requestId}/approve`, {
            method: 'POST',
          });
          assert.equal(approve.body.ok, true);
        },
      });
      assert.ok(res.session, `Expected authenticated session, got ${JSON.stringify(res.error)}`);
      activeSession = res.session;
      return `Paired device ${deviceIdentity.fingerprint} with SAS ${activeSession.sasCode}`;
    });

    await runTest('6. Two-way AES-256-GCM encrypted messages work end-to-end', async () => {
      const c2sId = crypto.randomUUID();
      const c2sText = 'Hello from diagnostic Android client';
      activeSession.sendEncrypted({
        kind: 'chat',
        id: c2sId,
        text: c2sText,
        sentAt: new Date().toISOString(),
      });
      const ack = await activeSession.waitPayload((p) => p.kind === 'chat_ack' && p.id === c2sId);
      assert.equal(ack.kind, 'chat_ack');

      const s2cText = 'Reply from Windows Desk Ox host';
      const sendRes = await httpJson<{ ok: boolean }>(`/api/host/devices/${deviceIdentity.deviceId}/message`, {
        method: 'POST',
        body: JSON.stringify({ text: s2cText }),
      });
      assert.equal(sendRes.body.ok, true);
      const inbound = await activeSession.waitPayload((p) => p.kind === 'chat' && p.text === s2cText);
      assert.equal(inbound.kind, 'chat');
      return 'Android→Host (with chat_ack) and Host→Android verified';
    });

    await runTest('7. Heartbeat ping/pong and RTT monitoring report real latency', async () => {
      const pingId = crypto.randomUUID();
      const sentAt = Date.now();
      activeSession.sendEncrypted({ kind: 'ping', id: pingId, sentAt });
      const pong = await activeSession.waitPayload((p) => p.kind === 'pong' && p.id === pingId);
      assert.equal(pong.kind, 'pong');
      const clientRtt = Math.max(0, Date.now() - (pong.kind === 'pong' ? pong.echoSentAt : sentAt));

      const hostPing = await httpJson<{ ok: boolean }>(`/api/host/devices/${deviceIdentity.deviceId}/ping`, {
        method: 'POST',
      });
      assert.equal(hostPing.body.ok, true);

      const hostRtt = await waitFor('host rttMs', async () => {
        const snap = await httpJson<HostSnapshot>('/api/host/snapshot');
        const dev = snap.body.devices.find((d) => d.deviceId === deviceIdentity.deviceId);
        return dev && typeof dev.rttMs === 'number' ? dev.rttMs : null;
      });
      return `Client RTT ${clientRtt}ms, Host RTT ${hostRtt}ms`;
    });

    await runTest('8. Replay protection and tampered ciphertext rejection hold', async () => {
      const replayEnv = activeSession.sendEncrypted({
        kind: 'ping',
        id: crypto.randomUUID(),
        sentAt: Date.now(),
      });
      // Re-send exact previous envelope (replay)
      activeSession.ws.send(JSON.stringify(replayEnv));

      await waitFor('replay_rejected log', async () => {
        const snap = await httpJson<HostSnapshot>('/api/host/snapshot');
        return snap.body.logs.find((l) => l.event === 'replay_rejected') ?? null;
      });

      // Now send tampered ciphertext (bit-flipped) and assert host closes socket with 4002
      const nextSeq = activeSession.sendSeq + 1;
      const valid = encryptEnvelope(activeSession.sessionKey, 'c2s', nextSeq, {
        kind: 'ping',
        id: 'tamper-test',
        sentAt: Date.now(),
      });
      const ctBuf = Buffer.from(valid.ct, 'base64');
      ctBuf[0] ^= 0xff;
      activeSession.ws.send(JSON.stringify({ ...valid, ct: ctBuf.toString('base64') }));

      const closed = await activeSession.closeEvent;
      assert.equal(closed.code, 4002, `Expected close code 4002 for tampered GCM frame, got ${closed.code}`);
      return 'Replay ignored + logged; tampered ciphertext closed with 4002';
    });

    await runTest('9. Automatic reconnection works after abrupt interruption', async () => {
      const re = await performHandshake({
        identity: deviceIdentity,
        mode: 'reconnect',
        expectedHostPub: activeSession.hostIdentityPubKey,
      });
      assert.ok(re.session, 'Reconnect failed');
      const authOk = re.session.receivedPayloads.find((p) => p.kind === 'auth_ok');
      assert.ok(authOk && authOk.kind === 'auth_ok' && authOk.reconnected === true, 'Expected reconnected: true');

      // Test abrupt socket drop via terminate()
      re.session.ws.terminate();
      await waitFor('host marks device disconnected after abrupt drop', async () => {
        const snap = await httpJson<HostSnapshot>('/api/host/snapshot');
        const dev = snap.body.devices.find((d) => d.deviceId === deviceIdentity.deviceId);
        return dev?.state === 'disconnected' ? true : null;
      });
      return 'Reconnected with mutual auth and detected abrupt terminate()';
    });

    await runTest('10. Silent dead-connection heartbeat timeout terminates unresponsive peer', async () => {
      const silent = await performHandshake({
        identity: deviceIdentity,
        mode: 'reconnect',
        expectedHostPub: activeSession.hostIdentityPubKey,
        autoPong: false,
      });
      assert.ok(silent.session);
      // Suppress WS-level automatic pong replies to simulate dead Wi-Fi link
      const rawSocket = silent.session.ws as unknown as { _receiver?: unknown; pong: () => void };
      rawSocket.pong = () => {};
      // Prevent ws library's automatic protocol pong emission on incoming ping frames
      silent.session.ws.removeAllListeners('ping');
      const sock = (silent.session.ws as unknown as { _socket?: { removeAllListeners: (e: string) => void } })._socket;
      void sock;

      // Actually override _sender.pong which ws uses internally for autoPong
      const sender = (silent.session.ws as unknown as { _sender?: { pong: () => void } })._sender;
      if (sender) sender.pong = () => {};

      await waitFor(
        'heartbeat_timeout detection on host',
        async () => {
          const snap = await httpJson<HostSnapshot>('/api/host/snapshot');
          return snap.body.logs.find((l) => l.event === 'heartbeat_timeout') ?? null;
        },
        7000,
      );

      await waitFor('host marks silent peer disconnected', async () => {
        const snap = await httpJson<HostSnapshot>('/api/host/snapshot');
        const dev = snap.body.devices.find((d) => d.deviceId === deviceIdentity.deviceId);
        return dev?.state === 'disconnected' ? true : null;
      });
      return 'Silent peer detected via heartbeat_timeout and cleaned up';
    });

    await runTest('11. Service restart persists identity & paired device for zero-re-pair reconnect', async () => {
      await stopService(proc);
      proc = startService(tempDataDir);

      const disc = await waitFor('restarted service /api/discovery', async () => {
        const res = await httpJson<{ hostFingerprint: string }>('/api/discovery');
        return res.status === 200 ? res.body : null;
      });
      assert.equal(disc.hostFingerprint, originalHostFingerprint, 'Host identity changed across restart!');

      const snapBefore = await httpJson<HostSnapshot>('/api/host/snapshot');
      assert.equal(
        snapBefore.body.devices.some((d) => d.deviceId === deviceIdentity.deviceId),
        true,
        'Paired device missing after service restart',
      );

      const re = await performHandshake({
        identity: deviceIdentity,
        mode: 'reconnect',
        expectedHostPub: activeSession.hostIdentityPubKey,
      });
      assert.ok(re.session, 'Reconnect after restart failed');
      const authOk = re.session.receivedPayloads.find((p) => p.kind === 'auth_ok');
      assert.ok(authOk && authOk.kind === 'auth_ok' && authOk.reconnected === true);
      re.session.ws.close(1000, 'Test done');
      return `Persisted fingerprint ${disc.hostFingerprint}; auto-reconnected after restart`;
    });

    console.log(`\nALL ${results.length}/${results.length} AUTOMATED DIAGNOSTIC TESTS PASSED.`);
  } finally {
    await stopService(proc);
    fs.rmSync(tempDataDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nDiagnostic suite failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});

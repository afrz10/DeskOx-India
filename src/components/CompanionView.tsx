import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  DESK_OX_PROTOCOL,
  type AppPayload,
  type WireEncryptedEnvelope,
  type WireFrame,
  type WireHello,
  type WirePairPending,
  type WireServerHello,
} from '../../service/src/types';
import {
  buildClientTranscript,
  buildServerTranscript,
  computeSasCode,
  decryptEnvelope,
  deriveSessionAesKey,
  encryptEnvelope,
  generateEphemeralEcdh,
  generateNonceBase64,
  loadOrCreateClientIdentity,
  signTranscript,
  verifyTranscript,
  type StoredClientIdentity,
} from '../lib/webCrypto';

interface PairedHostInfo {
  hostId: string;
  hostName: string;
  identityPubKey: string;
  pairedAt: string;
}

interface CompanionMessage {
  id: string;
  direction: 'inbound' | 'outbound' | 'system';
  text: string;
  timestamp: string;
}

type CompanionState =
  | 'disconnected'
  | 'connecting'
  | 'awaiting_approval'
  | 'connected'
  | 'reconnecting'
  | 'error';

const PAIRED_HOST_KEY = 'deskox_companion_paired_host_v1';
const DEVICE_NAME_KEY = 'deskox_companion_device_name_v1';

function readPairedHost(): PairedHostInfo | null {
  try {
    const raw = localStorage.getItem(PAIRED_HOST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PairedHostInfo;
    return parsed?.hostId && parsed?.identityPubKey ? parsed : null;
  } catch {
    return null;
  }
}

function getDeviceWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/device`;
}

export function CompanionView({
  onBackToHost,
  isDark,
  onToggleTheme,
}: {
  onBackToHost: () => void;
  isDark: boolean;
  onToggleTheme: () => void;
}) {
  const [identity, setIdentity] = useState<StoredClientIdentity | null>(null);
  const privateKeyRef = useRef<CryptoKey | null>(null);
  const [pairedHost, setPairedHost] = useState<PairedHostInfo | null>(() => readPairedHost());
  const [deviceName, setDeviceName] = useState<string>(
    () => localStorage.getItem(DEVICE_NAME_KEY) || 'Android Companion (Web)',
  );
  const [pairingCode, setPairingCode] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('code') ?? '').replace(/\D/g, '').slice(0, 6);
  });
  const [autoReconnect, setAutoReconnect] = useState(true);
  const [state, setState] = useState<CompanionState>('disconnected');
  const [sasCode, setSasCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [messages, setMessages] = useState<CompanionMessage[]>([]);
  const [draft, setDraft] = useState('');

  const wsRef = useRef<WebSocket | null>(null);
  const sessionKeyRef = useRef<CryptoKey | null>(null);
  const sendSeqRef = useRef(0);
  const recvSeqRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualDisconnectRef = useRef(false);
  const attemptRef = useRef(0);

  const appendMessage = useCallback((direction: CompanionMessage['direction'], text: string) => {
    setMessages((prev) => [
      ...prev.slice(-99),
      { id: crypto.randomUUID(), direction, text, timestamp: new Date().toISOString() },
    ]);
  }, []);

  const sendEncrypted = useCallback(async (payload: AppPayload) => {
    const ws = wsRef.current;
    const key = sessionKeyRef.current;
    if (!ws || !key || ws.readyState !== WebSocket.OPEN) return;
    sendSeqRef.current += 1;
    const env = await encryptEnvelope(key, 'c2s', sendSeqRef.current, payload);
    ws.send(JSON.stringify(env));
  }, []);

  const closeActiveSocket = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    const ws = wsRef.current;
    wsRef.current = null;
    sessionKeyRef.current = null;
    if (ws) {
      ws.onclose = null;
      ws.close(1000, 'Client closing');
    }
  }, []);

  const connect = useCallback(
    async (mode: 'pair' | 'reconnect', hostToTrust: PairedHostInfo | null, code?: string) => {
      if (!identity || !privateKeyRef.current) return;
      closeActiveSocket();
      manualDisconnectRef.current = false;
      setError(null);
      setSasCode(null);
      setState(mode === 'reconnect' && attemptRef.current > 0 ? 'reconnecting' : 'connecting');

      const ephemeral = await generateEphemeralEcdh();
      const clientNonce = generateNonceBase64(32);
      sendSeqRef.current = 0;
      recvSeqRef.current = 0;

      const ws = new WebSocket(getDeviceWsUrl());
      wsRef.current = ws;
      let pendingHostCandidate: PairedHostInfo | null = hostToTrust;

      ws.onopen = () => {
        const hello: WireHello = {
          type: 'hello',
          protocol: DESK_OX_PROTOCOL,
          mode,
          deviceId: identity.deviceId,
          deviceName: deviceName.trim() || 'Companion Device',
          platform: 'web-companion',
          model: navigator.userAgent.includes('Android') ? 'Android Browser' : 'Desktop Browser',
          appVersion: '0.1.0',
          identityPubKey: identity.publicKeySpkiBase64,
          ephemeralPubKey: ephemeral.publicKeySpkiBase64,
          nonce: clientNonce,
          ...(mode === 'pair' ? { pairingCode: (code ?? '').replace(/\s+/g, '') } : {}),
        };
        ws.send(JSON.stringify(hello));
      };

      ws.onmessage = async (event) => {
        try {
          const frame = JSON.parse(String(event.data)) as WireFrame;
          if (frame.type === 'error') {
            setError(frame.message);
            setState('error');
            appendMessage('system', `Error: ${frame.message}`);
            if (frame.code === 'UNPAIRED_DEVICE' || frame.code === 'INVALID_PAIRING_CODE') {
              manualDisconnectRef.current = true;
            }
            return;
          }

          if (frame.type === 'server_hello') {
            const sh = frame as WireServerHello;
            if (mode === 'reconnect' && hostToTrust && sh.identityPubKey !== hostToTrust.identityPubKey) {
              setError('Host identity key mismatch — refusing connection for safety.');
              setState('error');
              manualDisconnectRef.current = true;
              ws.close(4001, 'Host key mismatch');
              return;
            }

            const serverTranscript = buildServerTranscript({
              clientNonce,
              serverNonce: sh.nonce,
              clientEphemeralPub: ephemeral.publicKeySpkiBase64,
              serverEphemeralPub: sh.ephemeralPubKey,
              clientIdentityPub: identity.publicKeySpkiBase64,
            });
            const validHostSig = await verifyTranscript(sh.identityPubKey, serverTranscript, sh.signature);
            if (!validHostSig) {
              setError('Host signature verification failed.');
              setState('error');
              manualDisconnectRef.current = true;
              ws.close(4001, 'Invalid host signature');
              return;
            }

            const localSas = await computeSasCode({
              serverIdentityPub: sh.identityPubKey,
              clientIdentityPub: identity.publicKeySpkiBase64,
              serverNonce: sh.nonce,
              clientNonce,
            });
            setSasCode(localSas);

            sessionKeyRef.current = await deriveSessionAesKey({
              localEphemeralPrivateKey: ephemeral.privateKey,
              peerEphemeralPublicSpkiBase64: sh.ephemeralPubKey,
              clientNonceBase64: clientNonce,
              serverNonceBase64: sh.nonce,
            });

            pendingHostCandidate = {
              hostId: sh.hostId,
              hostName: sh.hostName,
              identityPubKey: sh.identityPubKey,
              pairedAt: new Date().toISOString(),
            };

            const clientTranscript = buildClientTranscript({
              serverNonce: sh.nonce,
              clientNonce,
              serverEphemeralPub: sh.ephemeralPubKey,
              clientEphemeralPub: ephemeral.publicKeySpkiBase64,
              serverIdentityPub: sh.identityPubKey,
            });
            const sig = await signTranscript(privateKeyRef.current!, clientTranscript);
            ws.send(JSON.stringify({ type: 'client_auth', signature: sig }));
            return;
          }

          if (frame.type === 'pair_pending') {
            const pending = frame as WirePairPending;
            setSasCode(pending.sasCode);
            setState('awaiting_approval');
            appendMessage('system', `Waiting for approval on DESK OX host (code ${pending.sasCode})`);
            return;
          }

          if (frame.type === 'enc' && sessionKeyRef.current) {
            const env = frame as WireEncryptedEnvelope;
            if (env.seq <= recvSeqRef.current) return;
            const payload = await decryptEnvelope<AppPayload>(sessionKeyRef.current, 's2c', env);
            recvSeqRef.current = env.seq;

            if (payload.kind === 'auth_ok') {
              attemptRef.current = 0;
              if (pendingHostCandidate) {
                localStorage.setItem(PAIRED_HOST_KEY, JSON.stringify(pendingHostCandidate));
                setPairedHost(pendingHostCandidate);
              }
              setState('connected');
              setError(null);
              appendMessage(
                'system',
                payload.reconnected
                  ? `Reconnected to ${payload.hostName}`
                  : `Paired and encrypted with ${payload.hostName}`,
              );
              return;
            }

            if (payload.kind === 'pair_rejected') {
              manualDisconnectRef.current = true;
              setError(payload.reason);
              setState('disconnected');
              appendMessage('system', `Pairing rejected: ${payload.reason}`);
              return;
            }

            if (payload.kind === 'ping') {
              await sendEncrypted({
                kind: 'pong',
                id: payload.id,
                echoSentAt: payload.sentAt,
                respondedAt: Date.now(),
              });
              return;
            }

            if (payload.kind === 'pong') {
              setRttMs(Math.max(0, Date.now() - payload.echoSentAt));
              return;
            }

            if (payload.kind === 'chat') {
              appendMessage('inbound', payload.text);
              await sendEncrypted({ kind: 'chat_ack', id: payload.id, receivedAt: new Date().toISOString() });
              return;
            }

            if (payload.kind === 'disconnect') {
              manualDisconnectRef.current = true;
              appendMessage('system', payload.reason);
              setState('disconnected');
            }
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Protocol decryption error');
          setState('error');
        }
      };

      ws.onclose = () => {
        wsRef.current = null;
        sessionKeyRef.current = null;
        if (manualDisconnectRef.current) {
          setState((prev) => (prev === 'error' ? 'error' : 'disconnected'));
          return;
        }
        const storedHost = readPairedHost();
        if (autoReconnect && storedHost) {
          const delay = Math.min(1200 * Math.pow(1.6, attemptRef.current), 10_000);
          attemptRef.current += 1;
          setState('reconnecting');
          reconnectTimerRef.current = setTimeout(() => {
            reconnectTimerRef.current = null;
            void connect('reconnect', storedHost);
          }, delay);
        } else {
          setState('disconnected');
        }
      };
    },
    [appendMessage, autoReconnect, closeActiveSocket, deviceName, identity, sendEncrypted],
  );

  useEffect(() => {
    let active = true;
    loadOrCreateClientIdentity().then(({ identity: id, privateKey }) => {
      if (!active) return;
      privateKeyRef.current = privateKey;
      setIdentity(id);
    });
    return () => {
      active = false;
      closeActiveSocket();
    };
  }, [closeActiveSocket]);

  useEffect(() => {
    if (!identity || !pairedHost || !autoReconnect) return;
    if (wsRef.current || state !== 'disconnected') return;
    void connect('reconnect', pairedHost);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identity]);

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    localStorage.setItem(DEVICE_NAME_KEY, deviceName.trim() || 'Companion Device');
    if (pairingCode.length !== 6) {
      setError('Enter the 6-digit pairing code shown on DESK OX.');
      return;
    }
    await connect('pair', null, pairingCode);
  };

  const handleManualDisconnect = async () => {
    manualDisconnectRef.current = true;
    await sendEncrypted({ kind: 'disconnect', reason: 'Disconnected by companion' });
    closeActiveSocket();
    setState('disconnected');
  };

  const handleUnpair = async () => {
    manualDisconnectRef.current = true;
    await sendEncrypted({ kind: 'disconnect', reason: 'Unpaired by companion' });
    closeActiveSocket();
    localStorage.removeItem(PAIRED_HOST_KEY);
    setPairedHost(null);
    setSasCode(null);
    setRttMs(null);
    setMessages([]);
    setState('disconnected');
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || state !== 'connected') return;
    setDraft('');
    appendMessage('outbound', text);
    await sendEncrypted({ kind: 'chat', id: crypto.randomUUID(), text, sentAt: new Date().toISOString() });
  };

  const handlePing = async () => {
    if (state !== 'connected') return;
    await sendEncrypted({ kind: 'ping', id: crypto.randomUUID(), sentAt: Date.now() });
  };

  return (
    <div className="min-h-screen bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface p-5 md:p-page-margin">
      <div className="mx-auto max-w-xl flex flex-col gap-gutter-lg">
        <header className="flex items-center justify-between gap-gutter-md">
          <button
            type="button"
            onClick={onBackToHost}
            className="inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded hover:bg-light-surface-container dark:hover:bg-dark-surface-container font-label text-label-lg text-light-on-surface-variant dark:text-dark-on-surface-variant"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">arrow_back</span>
            <span>Back to DESK OX</span>
          </button>

          <div className="flex items-center gap-gutter-sm">
            <span
              role="status"
              className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-0.5 rounded-full ${
                state === 'connected'
                  ? 'bg-light-success-container dark:bg-dark-success-container text-light-on-success-container dark:text-dark-on-success-container'
                  : 'bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
              }`}
            >
              <span className="font-label text-label-sm capitalize">{state.replace('_', ' ')}</span>
            </span>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Switch theme"
              className="p-1.5 rounded bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface-variant dark:text-dark-on-surface-variant"
            >
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">contrast</span>
            </button>
          </div>
        </header>

        <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-lg">
          <div className="flex items-center gap-gutter-md">
            <div className="w-11 h-11 rounded-md bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[22px]" aria-hidden="true">smartphone</span>
            </div>
            <div className="min-w-0">
              <h1 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface">
                DESK OX Companion
              </h1>
              <p className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums truncate">
                {identity ? `Device ID · ${identity.fingerprint}` : 'Initializing Web Crypto identity…'}
              </p>
            </div>
          </div>

          {error && (
            <div className="px-gutter-md py-gutter-sm rounded bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container font-body text-body-sm">
              {error}
            </div>
          )}

          {state === 'awaiting_approval' && sasCode && (
            <div className="p-gutter-xl rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/60 dark:border-dark-outline-variant/60 text-center flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Confirm this code matches the DESK OX host
              </span>
              <span className="font-mono text-display-lg tracking-widest text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {sasCode}
              </span>
            </div>
          )}

          {!pairedHost && state !== 'awaiting_approval' && (
            <form onSubmit={handlePairSubmit} className="flex flex-col gap-gutter-md">
              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Device name
                </span>
                <input
                  type="text"
                  maxLength={32}
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-md text-light-on-surface dark:text-dark-on-surface"
                />
              </label>

              <label className="flex flex-col gap-gutter-xs">
                <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  6-digit pairing code
                </span>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="000000"
                  value={pairingCode}
                  onChange={(e) => setPairingCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low text-center font-mono text-headline-lg tracking-widest text-light-on-surface dark:text-dark-on-surface tabular-nums"
                />
              </label>

              <button
                type="submit"
                disabled={!identity || pairingCode.length !== 6 || state === 'connecting'}
                className="w-full py-gutter-sm px-gutter-md rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-50"
              >
                <span className="font-label text-label-lg">
                  {state === 'connecting' ? 'Connecting…' : 'Request Secure Pairing'}
                </span>
              </button>
            </form>
          )}

          {pairedHost && (
            <div className="flex flex-col gap-gutter-md pt-gutter-md border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
              <div className="flex items-start justify-between gap-gutter-md">
                <div>
                  <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                    Paired host
                  </span>
                  <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                    {pairedHost.hostName}
                  </h2>
                  <p className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                    {state === 'connected'
                      ? `RTT ${rttMs ?? '—'} ms · AES-256-GCM`
                      : state === 'reconnecting'
                        ? 'Reconnecting automatically…'
                        : 'Disconnected'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-gutter-sm">
                {state === 'connected' ? (
                  <>
                    <button
                      type="button"
                      onClick={handlePing}
                      className="px-gutter-md py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-lg text-light-on-surface dark:text-dark-on-surface"
                    >
                      Ping Host
                    </button>
                    <button
                      type="button"
                      onClick={handleManualDisconnect}
                      className="px-gutter-md py-gutter-xs rounded bg-light-error-container dark:bg-dark-error-container font-label text-label-lg text-light-on-error-container dark:text-dark-on-error-container"
                    >
                      Disconnect
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void connect('reconnect', pairedHost)}
                    className="px-gutter-md py-gutter-xs rounded bg-light-primary dark:bg-dark-primary font-label text-label-lg text-light-on-primary dark:text-dark-on-primary"
                  >
                    Reconnect Now
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleUnpair}
                  className="px-gutter-md py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-lg text-light-on-surface-variant dark:text-dark-on-surface-variant"
                >
                  Unpair
                </button>
              </div>

              <label className="flex items-center gap-gutter-sm font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                <input
                  type="checkbox"
                  checked={autoReconnect}
                  onChange={(e) => setAutoReconnect(e.target.checked)}
                  className="rounded border-light-outline-variant dark:border-dark-outline-variant text-light-primary dark:text-dark-primary"
                />
                <span>Reconnect automatically on disconnect</span>
              </label>
            </div>
          )}
        </article>

        {pairedHost && (
          <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
            <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
              Encrypted messages
            </h2>
            <div className="h-52 overflow-y-auto flex flex-col gap-gutter-xs p-gutter-sm rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/40 dark:border-dark-outline-variant/40">
              {messages.length === 0 ? (
                <div className="flex-1 flex items-center justify-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  Send a test message to verify encrypted delivery.
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={`px-gutter-sm py-gutter-xs rounded text-body-sm ${
                      m.direction === 'system'
                        ? 'text-light-on-surface-variant dark:text-dark-on-surface-variant text-label-sm'
                        : m.direction === 'outbound'
                          ? 'ml-8 bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container'
                          : 'mr-8 bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                    }`}
                  >
                    <p className="break-words">{m.text}</p>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={handleSendChat} className="flex items-center gap-gutter-sm">
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                disabled={state !== 'connected'}
                placeholder={state === 'connected' ? 'Message DESK OX host…' : 'Connect to send messages'}
                className="flex-1 min-w-0 px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm text-light-on-surface dark:text-dark-on-surface disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={state !== 'connected' || !draft.trim()}
                className="px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40"
              >
                <span className="font-label text-label-lg">Send</span>
              </button>
            </form>
          </article>
        )}
      </div>
    </div>
  );
}

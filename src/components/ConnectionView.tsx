import React, { useState } from 'react';
import type { HostSnapshot } from '../../service/src/types';
import { hostApi } from '../lib/hostClient';

export function ConnectionView({ snapshot }: { snapshot: HostSnapshot | null }) {
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagNote, setDiagNote] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const connectedDevice = snapshot?.devices.find((d) => d.state === 'connected') ?? null;
  const primaryIface = snapshot?.networkInterfaces.find((i) => i.family === 'IPv4') ?? null;
  const messages = snapshot?.messages ?? [];

  const handleRunDiagnostics = async () => {
    setDiagRunning(true);
    setDiagNote(null);
    try {
      await hostApi.fetchSnapshot();
      if (connectedDevice) {
        await hostApi.pingDevice(connectedDevice.deviceId);
        setDiagNote(`Service reachable. Sent encrypted ping to ${connectedDevice.deviceName}.`);
      } else {
        setDiagNote('Background service reachable. No active device to ping.');
      }
    } catch (err) {
      setDiagNote(err instanceof Error ? err.message : 'Diagnostics failed');
    } finally {
      setDiagRunning(false);
    }
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connectedDevice || !draft.trim()) return;
    setSending(true);
    try {
      await hostApi.sendMessage(connectedDevice.deviceId, draft.trim());
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-gutter-xl">
      <section className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <h1 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Connection &amp; transport
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Inspect encrypted Wi-Fi health, transport availability, and live two-way messaging.
          </p>
        </div>

        <button
          type="button"
          disabled={diagRunning}
          onClick={handleRunDiagnostics}
          className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-surface-container-lowest dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container-highest transition-colors duration-state-change ease-state-change disabled:opacity-50"
        >
          <span className="material-symbols-outlined text-[18px]" aria-hidden="true">troubleshoot</span>
          <span className="font-label text-label-lg">
            {diagRunning ? 'Checking…' : 'Run Diagnostics'}
          </span>
        </button>
      </section>

      {diagNote && (
        <div className="px-gutter-md py-gutter-sm rounded bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/60 dark:border-dark-outline-variant/60 font-body text-body-sm text-light-on-surface dark:text-dark-on-surface">
          {diagNote}
        </div>
      )}

      {/* Wi-Fi & USB Transport Cards */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-gutter-lg items-stretch">
        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
          <header className="flex items-center justify-between">
            <div className="flex items-center gap-gutter-sm">
              <span className="material-symbols-outlined text-[20px] text-light-primary dark:text-dark-primary" aria-hidden="true">
                wifi
              </span>
              <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                Wireless connection
              </h2>
            </div>
            <span
              role="status"
              className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-0.5 rounded-full ${
                connectedDevice
                  ? 'bg-light-success-container dark:bg-dark-success-container text-light-on-success-container dark:text-dark-on-success-container'
                  : 'bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
              }`}
            >
              <span className="font-label text-label-sm">
                {connectedDevice ? 'Active' : 'Listening'}
              </span>
            </span>
          </header>

          <div className="flex flex-col gap-gutter-sm pt-gutter-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Host endpoint
              </span>
              <span className="font-mono text-mono-sm tabular-nums text-light-on-surface dark:text-dark-on-surface">
                {primaryIface?.address ?? '127.0.0.1'}:{snapshot?.listenPort ?? 3000}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Protocol
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface">
                {snapshot?.protocol ?? 'deskox/1'} · AES-256-GCM
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Round-trip latency
              </span>
              <span
                className={`font-mono text-mono-sm tabular-nums ${
                  connectedDevice?.rttMs !== null && connectedDevice?.rttMs !== undefined
                    ? 'text-light-success dark:text-dark-success'
                    : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                }`}
              >
                {connectedDevice?.rttMs !== null && connectedDevice?.rttMs !== undefined
                  ? `${connectedDevice.rttMs} ms`
                  : '—'}
              </span>
            </div>
          </div>
        </article>

        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
          <header className="flex items-center justify-between">
            <div className="flex items-center gap-gutter-sm">
              <span className="material-symbols-outlined text-[20px] text-light-on-surface-variant dark:text-dark-on-surface-variant" aria-hidden="true">
                usb
              </span>
              <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                USB &amp; Bluetooth
              </h2>
            </div>
            <span className="inline-flex items-center gap-gutter-xs px-gutter-sm py-0.5 rounded-full bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface">
              <span className="font-label text-label-sm">Milestone 2</span>
            </span>
          </header>

          <div className="flex flex-col gap-gutter-sm pt-gutter-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                USB wired bridge
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Not yet implemented
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Bluetooth RFCOMM
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Not yet implemented
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                LAN discovery
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface">
                UDP 44701 (standalone)
              </span>
            </div>
          </div>
        </article>
      </section>

      {/* Diagnostics & Live Encrypted Messaging */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg items-stretch">
        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Connection diagnostics
          </h2>
          <div className="flex flex-col divide-y divide-light-outline-variant/40 dark:divide-dark-outline-variant/40">
            <div className="py-gutter-sm flex items-center justify-between gap-2">
              <span className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface">
                ECDSA P-256 identity
              </span>
              <span className="font-mono text-mono-sm text-light-success dark:text-dark-success tabular-nums">
                {snapshot?.hostFingerprint ?? '—'}
              </span>
            </div>
            <div className="py-gutter-sm flex items-center justify-between gap-2">
              <span className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface">
                Paired device store
              </span>
              <span className="font-label text-label-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {snapshot?.devices.length ?? 0} saved
              </span>
            </div>
            <div className="py-gutter-sm flex items-center justify-between gap-2">
              <span className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface">
                Manual approval policy
              </span>
              <span className="font-label text-label-sm text-light-success dark:text-dark-success">
                Enforced
              </span>
            </div>
            <div className="py-gutter-sm flex items-center justify-between gap-2">
              <span className="font-body text-body-md text-light-on-surface dark:text-dark-on-surface">
                Heartbeat interval
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {snapshot ? `${snapshot.settings.heartbeatIntervalMs} ms` : '—'}
              </span>
            </div>
          </div>
        </article>

        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col justify-between gap-gutter-md">
          <div className="flex flex-col gap-gutter-sm">
            <div className="flex items-center justify-between">
              <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                Encrypted message channel
              </h2>
              <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                {connectedDevice ? connectedDevice.deviceName : 'Disconnected'}
              </span>
            </div>

            <div className="h-44 overflow-y-auto flex flex-col gap-gutter-xs p-gutter-sm rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/40 dark:border-dark-outline-variant/40">
              {messages.length === 0 ? (
                <div className="flex-1 flex items-center justify-center text-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  No encrypted messages exchanged yet.
                </div>
              ) : (
                messages.slice(-20).map((msg) => (
                  <div
                    key={msg.id}
                    className={`px-gutter-sm py-gutter-xs rounded text-body-sm ${
                      msg.channel === 'system'
                        ? 'text-light-on-surface-variant dark:text-dark-on-surface-variant text-label-sm'
                        : msg.direction === 'outbound'
                          ? 'ml-8 bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container'
                          : 'mr-8 bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                    }`}
                  >
                    <p className="break-words">{msg.text}</p>
                    <p className="font-mono text-[11px] opacity-70 tabular-nums mt-0.5">
                      {msg.direction === 'outbound' ? 'Host' : msg.deviceName} ·{' '}
                      {new Date(msg.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>

          <form onSubmit={handleSend} className="flex items-center gap-gutter-sm">
            <input
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={!connectedDevice || sending}
              placeholder={
                connectedDevice ? 'Send encrypted message…' : 'Connect a device to message'
              }
              className="flex-1 min-w-0 px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-sm text-light-on-surface dark:text-dark-on-surface disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={!connectedDevice || sending || !draft.trim()}
              className="px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-40 whitespace-nowrap"
            >
              <span className="font-label text-label-lg">Send</span>
            </button>
          </form>
        </article>
      </section>
    </div>
  );
}

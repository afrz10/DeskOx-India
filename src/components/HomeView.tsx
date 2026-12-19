import React, { useRef, useState } from 'react';
import type { HostSnapshot } from '../../service/src/types';
import { hostApi, type HostConnectionStatus } from '../lib/hostClient';
import type { NavRoute } from './ShellLayout';

interface HomeViewProps {
  snapshot: HostSnapshot | null;
  serviceStatus: HostConnectionStatus;
  onNavigate: (route: NavRoute) => void;
  onOpenCompanion: () => void;
}

export function HomeView({ snapshot, serviceStatus, onNavigate, onOpenCompanion }: HomeViewProps) {
  const [displayMode, setDisplayMode] = useState<'extended' | 'mirror'>('extended');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const disconnectDialogRef = useRef<HTMLDialogElement>(null);

  const connectedDevice = snapshot?.devices.find((d) => d.state === 'connected') ?? null;
  const pendingCount = snapshot?.pendingPairings.length ?? 0;
  const recentDevices = snapshot?.devices.slice(0, 3) ?? [];

  const handleConfirmDisconnect = async () => {
    disconnectDialogRef.current?.close();
    if (!connectedDevice) return;
    setBusy(true);
    setActionError(null);
    try {
      await hostApi.disconnectDevice(connectedDevice.deviceId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to disconnect device');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-gutter-xl">
      {/* Welcome Heading */}
      <section className="flex flex-wrap items-end justify-between gap-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <h1 className="font-display text-display-lg-mobile sm:text-display-lg text-light-on-surface dark:text-dark-on-surface text-balance">
            Ready to extend your workspace
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty">
            Monitor connection health, manage paired Android devices, and configure your Wi-Fi link.
          </p>
        </div>

        <span
          role="status"
          className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full ${
            connectedDevice
              ? 'bg-light-success-container dark:bg-dark-success-container text-light-on-success-container dark:text-dark-on-success-container'
              : serviceStatus === 'offline'
                ? 'bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container'
                : pendingCount > 0
                  ? 'bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container'
                  : 'bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              connectedDevice
                ? 'bg-light-success dark:bg-dark-success'
                : serviceStatus === 'offline'
                  ? 'bg-light-error dark:bg-dark-error'
                  : pendingCount > 0
                    ? 'bg-light-warning dark:bg-dark-warning'
                    : 'bg-light-outline dark:bg-dark-outline'
            }`}
            aria-hidden="true"
          />
          <span className="font-label text-label-sm">
            {connectedDevice
              ? 'Connected via Wi-Fi'
              : serviceStatus === 'offline'
                ? 'Service offline'
                : pendingCount > 0
                  ? `${pendingCount} pairing request${pendingCount === 1 ? '' : 's'}`
                  : 'Ready to pair'}
          </span>
        </span>
      </section>

      {actionError && (
        <div className="px-gutter-md py-gutter-sm rounded bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container font-body text-body-sm">
          {actionError}
        </div>
      )}

      {/* Primary Connection Card + Display Mode Overview */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-gutter-lg items-stretch">
        {/* Large Connection Card (2 cols) */}
        <article className="lg:col-span-2 p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col justify-between gap-gutter-xl">
          <div className="flex items-start justify-between gap-gutter-md">
            <div className="flex items-center gap-gutter-md min-w-0">
              <div className="w-12 h-12 rounded-md bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[24px]" aria-hidden="true">smartphone</span>
              </div>
              <div className="flex flex-col gap-gutter-xs min-w-0">
                <div className="flex flex-wrap items-center gap-gutter-sm">
                  <h2 className="font-headline text-headline-md text-light-on-surface dark:text-dark-on-surface truncate">
                    {connectedDevice ? connectedDevice.deviceName : snapshot?.hostName ?? 'Desk Ox Host'}
                  </h2>
                  <span className="font-mono text-mono-sm px-gutter-xs py-0.5 rounded-sm bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface">
                    {connectedDevice
                      ? connectedDevice.platform === 'android'
                        ? 'Android'
                        : 'Web Companion'
                      : snapshot?.protocol ?? 'deskox/1'}
                  </span>
                </div>
                <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                  {connectedDevice
                    ? `${connectedDevice.fingerprint} · Encrypted AES-256-GCM · TX ${connectedDevice.messagesSent} / RX ${connectedDevice.messagesReceived}`
                    : `Host fingerprint ${snapshot?.hostFingerprint ?? '—'} · ${snapshot?.devices.length ?? 0} paired device(s)`}
                </p>
              </div>
            </div>
          </div>

          {/* Wi-Fi / USB Indicators */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-md">
            <div className="p-gutter-md rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50 flex items-center justify-between">
              <div className="flex items-center gap-gutter-sm">
                <span
                  className={`material-symbols-outlined text-[20px] ${
                    connectedDevice
                      ? 'text-light-primary dark:text-dark-primary'
                      : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                  }`}
                  aria-hidden="true"
                >
                  wifi
                </span>
                <div className="flex flex-col">
                  <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                    Wi-Fi WebSocket
                  </span>
                  <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                    {connectedDevice ? 'Active link' : serviceStatus === 'online' ? 'Listening' : 'Offline'}
                  </span>
                </div>
              </div>
              <span
                className={`font-mono text-mono-sm tabular-nums ${
                  connectedDevice
                    ? 'text-light-success dark:text-dark-success'
                    : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                }`}
              >
                {connectedDevice?.rttMs !== null && connectedDevice?.rttMs !== undefined
                  ? `${connectedDevice.rttMs} ms`
                  : snapshot
                    ? `:${snapshot.listenPort}`
                    : '—'}
              </span>
            </div>

            <div className="p-gutter-md rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50 flex items-center justify-between">
              <div className="flex items-center gap-gutter-sm">
                <span className="material-symbols-outlined text-[20px] text-light-on-surface-variant dark:text-dark-on-surface-variant" aria-hidden="true">
                  usb
                </span>
                <div className="flex flex-col">
                  <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                    USB-C Bridge
                  </span>
                  <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                    Planned · Milestone 2
                  </span>
                </div>
              </div>
              <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Standby
              </span>
            </div>
          </div>

          {/* Primary Action Footer */}
          <footer className="flex flex-wrap items-center justify-between gap-gutter-md pt-gutter-sm border-t border-light-outline-variant/40 dark:border-dark-outline-variant/40">
            <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
              {connectedDevice
                ? `Connected since ${new Date(connectedDevice.connectedAt ?? connectedDevice.lastSeen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : pendingCount > 0
                  ? 'Pending approval in Devices'
                  : 'Pair a phone or open Companion Client'}
            </span>
            <div className="flex flex-wrap items-center gap-gutter-sm">
              <button
                type="button"
                onClick={onOpenCompanion}
                className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-surface-container-lowest dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container-highest transition-colors duration-state-change ease-state-change"
              >
                <span className="font-label text-label-lg">Companion Client</span>
              </button>

              {connectedDevice ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => disconnectDialogRef.current?.showModal()}
                  className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 active:scale-[0.98] transition-colors duration-state-change ease-state-change disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">link_off</span>
                  <span className="font-label text-label-lg">Disconnect Device</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onNavigate('devices')}
                  className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 active:scale-[0.98] transition-colors duration-state-change ease-state-change"
                >
                  <span className="material-symbols-outlined text-[18px]" aria-hidden="true">add_link</span>
                  <span className="font-label text-label-lg">
                    {pendingCount > 0 ? 'Review Pairing' : 'Pair Device'}
                  </span>
                </button>
              )}
            </div>
          </footer>
        </article>

        {/* Display Mode Overview Card (1 col) */}
        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col justify-between gap-gutter-md">
          <div className="flex flex-col gap-gutter-md">
            <header className="flex items-center justify-between">
              <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                Display mode
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('display')}
                className="font-label text-label-sm text-light-primary dark:text-dark-primary hover:underline"
              >
                Configure
              </button>
            </header>

            <div className="p-gutter-md rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50 flex items-center justify-center gap-gutter-sm py-gutter-xl">
              <div className="w-24 h-16 rounded border-2 border-light-outline dark:border-dark-outline bg-light-surface-container-lowest dark:bg-dark-surface-container flex flex-col items-center justify-center">
                <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  1 · Laptop
                </span>
              </div>
              <div className="w-10 h-16 rounded border-2 border-light-primary dark:border-dark-primary bg-light-primary-container/50 dark:bg-dark-primary-container/50 flex flex-col items-center justify-center">
                <span className="font-label text-label-sm text-light-on-primary-container dark:text-dark-on-primary-container">
                  {displayMode === 'extended' ? '2' : '1'}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-gutter-xs">
              <span className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                {displayMode === 'extended' ? 'Extended Display' : 'Screen Mirroring'}
              </span>
              <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty">
                {displayMode === 'extended'
                  ? 'Preference set to extend Windows to your Android screen. Streaming arrives in Milestone 2.'
                  : 'Preference set to mirror your primary desktop. Streaming arrives in Milestone 2.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setDisplayMode((m) => (m === 'extended' ? 'mirror' : 'extended'))}
            className="w-full inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-highest transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">swap_horiz</span>
            <span className="font-label text-label-lg">
              {displayMode === 'extended' ? 'Switch to Mirroring' : 'Switch to Extended'}
            </span>
          </button>
        </article>
      </section>

      {/* Quick Actions & Recent Connections */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg items-stretch">
        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Quick actions
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
            {[
              { label: 'Adjust Resolution', icon: 'aspect_ratio', action: () => onNavigate('display') },
              { label: 'Run Diagnostics', icon: 'troubleshoot', action: () => onNavigate('connection') },
              { label: 'Pair New Phone', icon: 'qr_code_2', action: () => onNavigate('devices') },
              { label: 'Service Settings', icon: 'speed', action: () => onNavigate('settings') },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={item.action}
                className="p-gutter-md rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50 hover:border-light-primary dark:hover:border-dark-primary transition-colors duration-state-change ease-state-change flex items-center gap-gutter-sm text-left"
              >
                <span className="material-symbols-outlined text-[18px] text-light-primary dark:text-dark-primary" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface">
                  {item.label}
                </span>
              </button>
            ))}
          </div>
        </article>

        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Recent connections
          </h2>
          {recentDevices.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/40 dark:border-dark-outline-variant/40 p-gutter-lg text-center">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                No paired devices recorded yet. Pair an Android phone or open the Companion Client.
              </span>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-light-outline-variant/40 dark:divide-dark-outline-variant/40">
              {recentDevices.map((device) => (
                <div key={device.deviceId} className="py-gutter-sm flex items-center justify-between gap-gutter-md">
                  <div className="flex items-center gap-gutter-sm min-w-0">
                    <span className="material-symbols-outlined text-[18px] text-light-on-surface-variant dark:text-dark-on-surface-variant" aria-hidden="true">
                      wifi
                    </span>
                    <div className="flex flex-col min-w-0">
                      <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface truncate">
                        {device.deviceName}
                      </span>
                      <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
                        {device.fingerprint}
                      </span>
                    </div>
                  </div>
                  <span
                    className={`font-mono text-mono-sm tabular-nums whitespace-nowrap ${
                      device.state === 'connected'
                        ? 'text-light-success dark:text-dark-success'
                        : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                    }`}
                  >
                    {device.state === 'connected'
                      ? 'Active now'
                      : new Date(device.lastSeen).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>

      {/* Disconnect Confirmation Modal */}
      <dialog
        ref={disconnectDialogRef}
        role="alertdialog"
        aria-labelledby="disconnect-modal-title"
        aria-describedby="disconnect-modal-body"
        className="m-auto w-full max-w-md p-gutter-xl rounded-lg bg-light-surface-container-lowest/95 dark:bg-dark-surface-container/95 backdrop-blur-md border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_16px_40px_rgba(0,0,0,0.12)] text-light-on-surface dark:text-dark-on-surface"
      >
        <header className="mb-gutter-sm">
          <h2 id="disconnect-modal-title" className="font-headline text-headline-md">
            Disconnect {connectedDevice?.deviceName ?? 'device'}?
          </h2>
        </header>
        <div id="disconnect-modal-body" className="mb-gutter-xl">
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            This ends the active encrypted Wi-Fi session. Saved pairing keys remain stored for automatic reconnection.
          </p>
        </div>
        <footer className="flex items-center justify-end gap-gutter-sm">
          <button
            type="button"
            onClick={() => disconnectDialogRef.current?.close()}
            className="px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high"
          >
            <span className="font-label text-label-lg">Cancel</span>
          </button>
          <button
            type="button"
            onClick={handleConfirmDisconnect}
            className="px-gutter-md py-gutter-sm rounded bg-light-error dark:bg-dark-error text-light-on-error dark:text-dark-on-error hover:opacity-90"
          >
            <span className="font-label text-label-lg">Disconnect</span>
          </button>
        </footer>
      </dialog>
    </div>
  );
}

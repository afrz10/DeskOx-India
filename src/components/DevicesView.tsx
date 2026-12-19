import React, { useEffect, useRef, useState } from 'react';
import type { HostSnapshot, LiveDeviceStatus } from '../../service/src/types';
import { hostApi } from '../lib/hostClient';

interface DevicesViewProps {
  snapshot: HostSnapshot | null;
  onOpenCompanion: () => void;
  onGoDisplay: () => void;
}

export function DevicesView({ snapshot, onOpenCompanion, onGoDisplay }: DevicesViewProps) {
  const [qrData, setQrData] = useState<{ companionUrl: string; qrDataUrl: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [modalTarget, setModalTarget] = useState<{ device: LiveDeviceStatus; mode: 'disconnect' | 'forget' } | null>(
    null,
  );
  const confirmDialogRef = useRef<HTMLDialogElement>(null);

  const pairing = snapshot?.pairingSession;
  const devices = snapshot?.devices ?? [];
  const pending = snapshot?.pendingPairings ?? [];

  useEffect(() => {
    if (!pairing?.active || !pairing.expiresAt) {
      setQrData(null);
      setRemainingSeconds(0);
      return;
    }

    let cancelled = false;
    hostApi
      .fetchPairingQr()
      .then((res) => {
        if (!cancelled) setQrData({ companionUrl: res.companionUrl, qrDataUrl: res.qrDataUrl });
      })
      .catch(() => {
        if (!cancelled) setQrData(null);
      });

    const tick = () => {
      const diff = Math.max(0, Math.round((new Date(pairing.expiresAt!).getTime() - Date.now()) / 1000));
      setRemainingSeconds(diff);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [pairing?.active, pairing?.sessionId, pairing?.expiresAt]);

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusyKey(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyKey(null);
    }
  };

  const openConfirm = (device: LiveDeviceStatus, mode: 'disconnect' | 'forget') => {
    setModalTarget({ device, mode });
    confirmDialogRef.current?.showModal();
  };

  const executeConfirm = async () => {
    const target = modalTarget;
    confirmDialogRef.current?.close();
    setModalTarget(null);
    if (!target) return;
    if (target.mode === 'disconnect') {
      await runAction(`disc-${target.device.deviceId}`, () => hostApi.disconnectDevice(target.device.deviceId));
    } else {
      await runAction(`forget-${target.device.deviceId}`, () => hostApi.forgetDevice(target.device.deviceId));
    }
  };

  const handleCopyLink = async () => {
    if (!qrData) return;
    try {
      await navigator.clipboard.writeText(qrData.companionUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const formatCode = (code: string) => `${code.slice(0, 3)}-${code.slice(3, 6)}`;
  const formatTime = (sec: number) => `${Math.floor(sec / 60)}:${(sec % 60).toString().padStart(2, '0')}`;

  return (
    <div className="flex flex-col gap-gutter-xl">
      {/* Page Header */}
      <section className="flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <h1 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
            Detected Android devices
          </h1>
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Manage trusted wireless devices and approve new encrypted pairing requests.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-gutter-sm">
          <button
            type="button"
            onClick={onOpenCompanion}
            className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-surface-container-lowest dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container-highest transition-colors duration-state-change ease-state-change"
          >
            <span className="material-symbols-outlined text-[18px]" aria-hidden="true">open_in_new</span>
            <span className="font-label text-label-lg">Open Companion</span>
          </button>

          {pairing?.active ? (
            <button
              type="button"
              disabled={busyKey === 'cancel-pair'}
              onClick={() => runAction('cancel-pair', () => hostApi.cancelPairing())}
              className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface border border-light-outline-variant dark:border-dark-outline-variant hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-highest transition-colors duration-state-change ease-state-change"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">close</span>
              <span className="font-label text-label-lg">Close Pairing</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={busyKey === 'start-pair' || !snapshot}
              onClick={() => runAction('start-pair', () => hostApi.startPairing())}
              className="inline-flex items-center justify-center gap-gutter-sm px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 transition-colors duration-state-change ease-state-change disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">add_link</span>
              <span className="font-label text-label-lg">Pair Device</span>
            </button>
          )}
        </div>
      </section>

      {error && (
        <div className="px-gutter-md py-gutter-sm rounded bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container font-body text-body-sm">
          {error}
        </div>
      )}

      {/* Pending Pairing Approvals */}
      {pending.length > 0 && (
        <section className="flex flex-col gap-gutter-md">
          {pending.map((req) => (
            <article
              key={req.requestId}
              className="p-gutter-xl rounded-lg bg-light-warning-container/40 dark:bg-dark-warning-container/25 border border-light-warning/40 dark:border-dark-warning/40 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-wrap items-center justify-between gap-gutter-md"
            >
              <div className="flex items-center gap-gutter-md min-w-0">
                <div className="w-11 h-11 rounded-md bg-light-warning-container dark:bg-dark-warning-container text-light-on-warning-container dark:text-dark-on-warning-container flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[22px]" aria-hidden="true">verified_user</span>
                </div>
                <div className="flex flex-col gap-gutter-xs min-w-0">
                  <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
                    Approve {req.deviceName}?
                  </h2>
                  <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                    {req.platform === 'android' ? 'Android' : 'Web Companion'} · {req.fingerprint} · Verify code:{' '}
                    <span className="font-mono font-semibold text-light-on-surface dark:text-dark-on-surface">
                      {req.sasCode}
                    </span>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-gutter-sm">
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => runAction(`reject-${req.requestId}`, () => hostApi.rejectPairing(req.requestId))}
                  className="px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-lowest dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high"
                >
                  <span className="font-label text-label-lg">Reject</span>
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => runAction(`approve-${req.requestId}`, () => hostApi.approvePairing(req.requestId))}
                  className="px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90"
                >
                  <span className="font-label text-label-lg">Approve</span>
                </button>
              </div>
            </article>
          ))}
        </section>
      )}

      {/* Device List */}
      <section className="flex flex-col gap-gutter-md">
        {devices.length === 0 ? (
          <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/70 dark:bg-dark-surface-container/60 backdrop-blur-sm border border-light-outline-variant/40 dark:border-dark-outline-variant/40 flex flex-col items-center justify-center text-center gap-gutter-sm py-12">
            <span className="material-symbols-outlined text-[28px] text-light-on-surface-variant dark:text-dark-on-surface-variant" aria-hidden="true">
              smartphone
            </span>
            <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
              No paired devices yet
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant max-w-md">
              Click Pair Device to generate a one-time pairing code, then open the Android app or the browser Companion Client.
            </p>
          </article>
        ) : (
          devices.map((device) => {
            const connected = device.state === 'connected';
            return (
              <article
                key={device.deviceId}
                className={`p-gutter-xl rounded-lg backdrop-blur-sm flex flex-wrap items-center justify-between gap-gutter-md ${
                  connected
                    ? 'bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)]'
                    : 'bg-light-surface-container-lowest/70 dark:bg-dark-surface-container/60 border border-light-outline-variant/40 dark:border-dark-outline-variant/40'
                }`}
              >
                <div className="flex items-center gap-gutter-md min-w-0">
                  <div
                    className={`w-11 h-11 rounded-md flex items-center justify-center shrink-0 ${
                      connected
                        ? 'bg-light-primary-container dark:bg-dark-primary-container text-light-on-primary-container dark:text-dark-on-primary-container'
                        : 'bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface-variant dark:text-dark-on-surface-variant opacity-80'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[22px]" aria-hidden="true">smartphone</span>
                  </div>
                  <div className="flex flex-col gap-gutter-xs min-w-0">
                    <div className="flex flex-wrap items-center gap-gutter-sm">
                      <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface truncate">
                        {device.deviceName}
                      </h2>
                      <span
                        role="status"
                        className={`inline-flex items-center gap-gutter-xs px-gutter-sm py-0.5 rounded-full ${
                          connected
                            ? 'bg-light-success-container dark:bg-dark-success-container text-light-on-success-container dark:text-dark-on-success-container'
                            : 'bg-light-surface-container dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                        }`}
                      >
                        {connected && (
                          <span className="w-1.5 h-1.5 rounded-full bg-light-success dark:bg-dark-success" aria-hidden="true" />
                        )}
                        <span className="font-label text-label-sm">
                          {connected ? 'Connected' : 'Offline'}
                        </span>
                      </span>
                    </div>
                    <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
                      {device.platform === 'android' ? 'Android' : 'Web Companion'} ·{' '}
                      <span className="font-mono text-mono-sm">{device.fingerprint}</span> ·{' '}
                      {connected
                        ? `Wi-Fi · RTT ${device.rttMs ?? '—'} ms`
                        : `Last seen ${new Date(device.lastSeen).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-gutter-sm">
                  {connected && (
                    <>
                      <button
                        type="button"
                        onClick={onGoDisplay}
                        className="px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high"
                      >
                        <span className="font-label text-label-lg">Display Options</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openConfirm(device, 'disconnect')}
                        className="px-gutter-md py-gutter-sm rounded bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container hover:opacity-90"
                      >
                        <span className="font-label text-label-lg">Disconnect</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => openConfirm(device, 'forget')}
                    className="px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high"
                  >
                    <span className="font-label text-label-lg">Forget</span>
                  </button>
                </div>
              </article>
            );
          })
        )}
      </section>

      {/* Wireless Pairing Card */}
      <section>
        <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-wrap items-center justify-between gap-gutter-lg">
          <div className="flex flex-col gap-gutter-sm max-w-xl">
            <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
              Wireless device pairing
            </h2>
            <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant text-pretty">
              {pairing?.active && pairing.pairingCode
                ? `Enter this one-time pairing code in the DESK OX companion app. Expires in ${formatTime(remainingSeconds)}. Attempts used: ${pairing.attemptsUsed}/${pairing.maxAttempts}.`
                : 'Start a pairing window to generate a fresh one-time 6-digit code and scannable QR code for your Android phone or browser companion.'}
            </p>
            {pairing?.active && qrData && (
              <div className="flex flex-wrap items-center gap-gutter-sm pt-gutter-xs">
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high"
                >
                  <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                    {copied ? 'check' : 'content_copy'}
                  </span>
                  <span className="font-label text-label-sm">{copied ? 'Copied link' : 'Copy pairing link'}</span>
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-gutter-md">
            {pairing?.active && qrData && (
              <div className="rounded-md bg-white p-2 border border-light-outline-variant/60 shrink-0">
                <img src={qrData.qrDataUrl} alt="DESK OX pairing QR code" className="w-24 h-24 object-contain" />
              </div>
            )}
            <div className="flex items-center gap-gutter-md px-gutter-lg py-gutter-md rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-low border border-light-outline-variant/60 dark:border-dark-outline-variant/60">
              <span className="font-mono text-headline-md tracking-widest tabular-nums text-light-on-surface dark:text-dark-on-surface">
                {pairing?.active && pairing.pairingCode ? formatCode(pairing.pairingCode) : '--- ---'}
              </span>
            </div>
          </div>
        </article>
      </section>

      {/* Disconnect / Forget Confirmation Modal */}
      <dialog
        ref={confirmDialogRef}
        role="alertdialog"
        aria-labelledby="device-modal-title"
        className="m-auto w-full max-w-md p-gutter-xl rounded-lg bg-light-surface-container-lowest/95 dark:bg-dark-surface-container/95 backdrop-blur-md border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_16px_40px_rgba(0,0,0,0.12)] text-light-on-surface dark:text-dark-on-surface"
      >
        <header className="mb-gutter-sm">
          <h2 id="device-modal-title" className="font-headline text-headline-md">
            {modalTarget?.mode === 'forget'
              ? `Forget ${modalTarget.device.deviceName}?`
              : `Disconnect ${modalTarget?.device.deviceName ?? 'device'}?`}
          </h2>
        </header>
        <div className="mb-gutter-xl">
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            {modalTarget?.mode === 'forget'
              ? 'This ends any active session and removes saved public keys so the device must pair again.'
              : 'This closes the active encrypted Wi-Fi session. Saved pairing keys remain available for automatic reconnection.'}
          </p>
        </div>
        <footer className="flex items-center justify-end gap-gutter-sm">
          <button
            type="button"
            onClick={() => confirmDialogRef.current?.close()}
            className="px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface"
          >
            <span className="font-label text-label-lg">Cancel</span>
          </button>
          <button
            type="button"
            onClick={executeConfirm}
            className="px-gutter-md py-gutter-sm rounded bg-light-error dark:bg-dark-error text-light-on-error dark:text-dark-on-error"
          >
            <span className="font-label text-label-lg">Confirm</span>
          </button>
        </footer>
      </dialog>
    </div>
  );
}

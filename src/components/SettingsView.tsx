import React, { useEffect, useRef, useState } from 'react';
import type { HostSnapshot, LogLevel } from '../../service/src/types';
import { hostApi } from '../lib/hostClient';

interface SettingsViewProps {
  snapshot: HostSnapshot | null;
  isDark: boolean;
  onSetTheme: (dark: boolean) => void;
}

export function SettingsView({ snapshot, isDark, onSetTheme }: SettingsViewProps) {
  const [hostName, setHostName] = useState(snapshot?.settings.hostName ?? '');
  const [pairingWindow, setPairingWindow] = useState(snapshot?.settings.pairingWindowSeconds ?? 180);
  const [heartbeatMs, setHeartbeatMs] = useState(snapshot?.settings.heartbeatIntervalMs ?? 5000);
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<string | null>(null);
  const [logFilter, setLogFilter] = useState<'all' | LogLevel>('all');
  const resetDialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!snapshot) return;
    setHostName(snapshot.settings.hostName);
    setPairingWindow(snapshot.settings.pairingWindowSeconds);
    setHeartbeatMs(snapshot.settings.heartbeatIntervalMs);
  }, [snapshot?.settings.hostName, snapshot?.settings.pairingWindowSeconds, snapshot?.settings.heartbeatIntervalMs]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveNote(null);
    try {
      await hostApi.updateSettings({
        hostName: hostName.trim(),
        pairingWindowSeconds: Number(pairingWindow),
        heartbeatIntervalMs: Number(heartbeatMs),
      });
      setSaveNote('Saved to disk');
      setTimeout(() => setSaveNote(null), 2000);
    } catch (err) {
      setSaveNote(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmReset = async () => {
    resetDialogRef.current?.close();
    localStorage.removeItem('deskox-display-prefs-v1');
    await hostApi.updateSettings({ pairingWindowSeconds: 180, heartbeatIntervalMs: 5000 });
    setSaveNote('Defaults restored');
    setTimeout(() => setSaveNote(null), 2000);
  };

  const handleExportLogs = () => {
    const content = (snapshot?.logs ?? []).map((entry) => JSON.stringify(entry)).join('\n');
    const blob = new Blob([content], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `desk-ox-diagnostics-${new Date().toISOString().slice(0, 10)}.jsonl`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const filteredLogs = (snapshot?.logs ?? [])
    .filter((entry) => (logFilter === 'all' ? true : entry.level === logFilter))
    .slice()
    .reverse();

  return (
    <div className="flex flex-col gap-gutter-xl">
      <section className="flex flex-col gap-gutter-xs">
        <h1 className="font-headline text-headline-lg text-light-on-surface dark:text-dark-on-surface">
          Application settings
        </h1>
        <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
          Customize appearance, connectivity service behavior, and inspect diagnostic logs.
        </p>
      </section>

      {/* Appearance & Theme */}
      <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Appearance
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Select Light or Dark theme for the DESK OX desktop window.
          </p>
        </div>
        <div className="flex items-center gap-gutter-xs p-1 rounded bg-light-surface-container dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50">
          <button
            type="button"
            onClick={() => onSetTheme(false)}
            className={`px-gutter-md py-gutter-xs rounded-sm font-label text-label-lg transition-colors ${
              !isDark
                ? 'bg-light-surface-container-lowest text-light-on-surface shadow-sm'
                : 'bg-transparent text-dark-on-surface-variant hover:text-dark-on-surface'
            }`}
          >
            Light
          </button>
          <button
            type="button"
            onClick={() => onSetTheme(true)}
            className={`px-gutter-md py-gutter-xs rounded-sm font-label text-label-lg transition-colors ${
              isDark
                ? 'bg-dark-surface-container-high text-dark-on-surface shadow-sm'
                : 'bg-transparent text-light-on-surface-variant hover:text-light-on-surface'
            }`}
          >
            Dark
          </button>
        </div>
      </article>

      {/* Host Configuration & Network Info */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-gutter-lg items-stretch">
        <form
          onSubmit={handleSave}
          className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md"
        >
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Startup &amp; connection
          </h2>

          <label className="flex flex-col gap-gutter-xs">
            <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              Host display name
            </span>
            <input
              type="text"
              maxLength={32}
              value={hostName}
              onChange={(e) => setHostName(e.target.value)}
              className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-body text-body-md text-light-on-surface dark:text-dark-on-surface"
            />
          </label>

          <div className="grid grid-cols-2 gap-gutter-sm">
            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Pairing window (s)
              </span>
              <input
                type="number"
                min={60}
                max={600}
                step={30}
                value={pairingWindow}
                onChange={(e) => setPairingWindow(Number(e.target.value))}
                className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm tabular-nums text-light-on-surface dark:text-dark-on-surface"
              />
            </label>
            <label className="flex flex-col gap-gutter-xs">
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Heartbeat (ms)
              </span>
              <input
                type="number"
                min={2000}
                max={30000}
                step={1000}
                value={heartbeatMs}
                onChange={(e) => setHeartbeatMs(Number(e.target.value))}
                className="w-full px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container-low font-mono text-mono-sm tabular-nums text-light-on-surface dark:text-dark-on-surface"
              />
            </label>
          </div>

          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
            Background service starts at Windows logon via <span className="font-mono text-mono-sm">service/scripts/install-windows-service.ps1</span>. The UI opens only when launched manually.
          </p>

          <div className="flex items-center gap-gutter-sm mt-auto pt-gutter-xs">
            <button
              type="submit"
              disabled={saving || !snapshot}
              className="px-gutter-md py-gutter-sm rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-90 disabled:opacity-50"
            >
              <span className="font-label text-label-lg">{saving ? 'Saving…' : 'Save Settings'}</span>
            </button>
            {saveNote && (
              <span className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                {saveNote}
              </span>
            )}
          </div>
        </form>

        <article className="h-full p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Host identity &amp; network
          </h2>
          <div className="flex flex-col divide-y divide-light-outline-variant/40 dark:divide-dark-outline-variant/40">
            <div className="py-gutter-sm flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Protocol
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface">
                {snapshot?.protocol ?? '—'}
              </span>
            </div>
            <div className="py-gutter-sm flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Fingerprint
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {snapshot?.hostFingerprint ?? '—'}
              </span>
            </div>
            <div className="py-gutter-sm flex items-center justify-between gap-2">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Service port
              </span>
              <span className="font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {snapshot?.listenPort ?? '—'}
              </span>
            </div>
            <div className="py-gutter-sm flex flex-col gap-gutter-xs">
              <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                Network interfaces
              </span>
              <div className="flex flex-col gap-1 font-mono text-mono-sm text-light-on-surface dark:text-dark-on-surface tabular-nums">
                {(snapshot?.networkInterfaces ?? []).length === 0 ? (
                  <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">
                    No external interfaces reported
                  </span>
                ) : (
                  snapshot!.networkInterfaces.map((iface) => (
                    <span key={`${iface.name}-${iface.address}`}>
                      {iface.name} · {iface.address} ({iface.family})
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>
        </article>
      </div>

      {/* Diagnostic Logs */}
      <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-col gap-gutter-md">
        <div className="flex flex-wrap items-center justify-between gap-gutter-md">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            Diagnostic logs
          </h2>
          <div className="flex flex-wrap items-center gap-gutter-sm">
            <div className="flex items-center gap-gutter-xs p-1 rounded bg-light-surface-container dark:bg-dark-surface-container-low border border-light-outline-variant/50 dark:border-dark-outline-variant/50">
              {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLogFilter(lvl)}
                  className={`px-gutter-sm py-1 rounded-sm font-label text-label-sm capitalize ${
                    logFilter === lvl
                      ? 'bg-light-surface-container-lowest dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface shadow-sm'
                      : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={handleExportLogs}
              className="px-gutter-md py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high"
            >
              Export JSONL
            </button>
            <button
              type="button"
              onClick={() => hostApi.clearLogs()}
              className="px-gutter-md py-1.5 rounded border border-light-outline-variant dark:border-dark-outline-variant font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container-high"
            >
              Clear
            </button>
          </div>
        </div>

        <div className="max-h-72 overflow-y-auto rounded-md bg-light-surface-container-low dark:bg-dark-surface-container-lowest border border-light-outline-variant/50 dark:border-dark-outline-variant/50">
          {filteredLogs.length === 0 ? (
            <p className="p-gutter-xl text-center font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
              No diagnostic events match this filter.
            </p>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead className="border-b border-light-outline-variant/50 dark:border-dark-outline-variant/50">
                <tr className="font-label text-label-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  <th className="px-gutter-sm py-gutter-xs font-medium">Time</th>
                  <th className="px-gutter-sm py-gutter-xs font-medium">Level</th>
                  <th className="px-gutter-sm py-gutter-xs font-medium">Component</th>
                  <th className="px-gutter-sm py-gutter-xs font-medium">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-light-outline-variant/30 dark:divide-dark-outline-variant/30">
                {filteredLogs.map((entry) => (
                  <tr key={entry.id} className="font-mono text-mono-sm">
                    <td className="px-gutter-sm py-gutter-xs text-light-on-surface-variant dark:text-dark-on-surface-variant whitespace-nowrap tabular-nums">
                      {new Date(entry.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                    <td
                      className={`px-gutter-sm py-gutter-xs uppercase whitespace-nowrap ${
                        entry.level === 'error'
                          ? 'text-light-error dark:text-dark-error'
                          : entry.level === 'warn'
                            ? 'text-light-warning dark:text-dark-warning'
                            : 'text-light-primary dark:text-dark-primary'
                      }`}
                    >
                      {entry.level}
                    </td>
                    <td className="px-gutter-sm py-gutter-xs text-light-on-surface-variant dark:text-dark-on-surface-variant whitespace-nowrap">
                      {entry.component}
                    </td>
                    <td className="px-gutter-sm py-gutter-xs font-body text-body-sm text-light-on-surface dark:text-dark-on-surface">
                      {entry.message}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </article>

      {/* About DESK OX & Reset */}
      <article className="p-gutter-xl rounded-lg bg-light-surface-container-lowest/90 dark:bg-dark-surface-container/85 backdrop-blur-sm border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_2px_12px_rgba(0,0,0,0.04)] flex flex-wrap items-center justify-between gap-gutter-md">
        <div className="flex flex-col gap-gutter-xs">
          <h2 className="font-title text-title-md text-light-on-surface dark:text-dark-on-surface">
            About DESK OX
          </h2>
          <p className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            Version 0.1.0 (Milestone 1) · Protocol deskox/1 · USB &amp; Bluetooth planned for Milestone 2
          </p>
        </div>
        <button
          type="button"
          onClick={() => resetDialogRef.current?.showModal()}
          className="px-gutter-md py-gutter-sm rounded bg-light-error-container dark:bg-dark-error-container text-light-on-error-container dark:text-dark-on-error-container hover:opacity-90"
        >
          <span className="font-label text-label-lg">Reset Preferences</span>
        </button>
      </article>

      {/* Reset Confirmation Modal */}
      <dialog
        ref={resetDialogRef}
        role="alertdialog"
        aria-labelledby="reset-modal-title"
        className="m-auto w-full max-w-md p-gutter-xl rounded-lg bg-light-surface-container-lowest/95 dark:bg-dark-surface-container/95 backdrop-blur-md border border-light-outline-variant/60 dark:border-dark-outline-variant/60 shadow-[0_16px_40px_rgba(0,0,0,0.12)] text-light-on-surface dark:text-dark-on-surface"
      >
        <header className="mb-gutter-sm">
          <h2 id="reset-modal-title" className="font-headline text-headline-md">
            Reset all preferences?
          </h2>
        </header>
        <div className="mb-gutter-xl">
          <p className="font-body text-body-md text-light-on-surface-variant dark:text-dark-on-surface-variant">
            This restores default display and service timing settings. Paired devices will remain saved.
          </p>
        </div>
        <footer className="flex items-center justify-end gap-gutter-sm">
          <button
            type="button"
            onClick={() => resetDialogRef.current?.close()}
            className="px-gutter-md py-gutter-sm rounded border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface"
          >
            <span className="font-label text-label-lg">Cancel</span>
          </button>
          <button
            type="button"
            onClick={handleConfirmReset}
            className="px-gutter-md py-gutter-sm rounded bg-light-error dark:bg-dark-error text-light-on-error dark:text-dark-on-error"
          >
            <span className="font-label text-label-lg">Reset</span>
          </button>
        </footer>
      </dialog>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import type { HostConnectionStatus } from '../lib/hostClient';

export type NavRoute = 'dashboard' | 'devices' | 'display' | 'connection' | 'settings';

interface ShellLayoutProps {
  activeRoute: NavRoute;
  onNavigate: (route: NavRoute) => void;
  serviceStatus: HostConnectionStatus;
  connectedDeviceName: string | null;
  pairedCount: number;
  pendingCount: number;
  hostAddress: string | null;
  isDark: boolean;
  onToggleTheme: () => void;
  children: React.ReactNode;
}

const ROUTE_META: Record<NavRoute, { label: string; crumb: string; icon: string }> = {
  dashboard: { label: 'Dashboard', crumb: 'Windows Host', icon: 'space_dashboard' },
  devices: { label: 'Devices', crumb: 'Android Hardware & Pairing', icon: 'smartphone' },
  display: { label: 'Display', crumb: 'Virtual Monitor', icon: 'monitor' },
  connection: { label: 'Connection', crumb: 'Wi-Fi, USB & Diagnostics', icon: 'usb' },
  settings: { label: 'Settings', crumb: 'Preferences & System', icon: 'tune' },
};

export function ShellLayout({
  activeRoute,
  onNavigate,
  serviceStatus,
  connectedDeviceName,
  pairedCount,
  pendingCount,
  hostAddress,
  isDark,
  onToggleTheme,
  children,
}: ShellLayoutProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const handleFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', handleFs);
    return () => document.removeEventListener('fullscreenchange', handleFs);
  }, []);

  const toggleFullscreen = async () => {
    const electron = (window as unknown as { deskOx?: { toggleFullscreen?: () => Promise<boolean> } }).deskOx;
    if (electron?.toggleFullscreen) {
      const next = await electron.toggleFullscreen();
      setIsFullscreen(Boolean(next));
      return;
    }
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Browser declined fullscreen
    }
  };

  const navOrder: NavRoute[] = ['dashboard', 'devices', 'display', 'connection', 'settings'];
  const activeMeta = ROUTE_META[activeRoute];
  const badgeCount = pendingCount > 0 ? pendingCount : pairedCount;

  return (
    <div className="flex min-h-screen w-full flex-col md:flex-row bg-light-surface dark:bg-dark-surface text-light-on-surface dark:text-dark-on-surface">
      {/* Left Sidebar (Exact DESK OX Desktop Utility Shell) */}
      <aside className="hidden md:flex w-56 shrink-0 min-h-screen border-r border-light-outline-variant/60 dark:border-dark-outline-variant/60 bg-light-surface-container-low/80 dark:bg-dark-surface-container-low/80 backdrop-blur-md flex-col justify-between p-gutter-md sticky top-0 h-screen">
        <div className="flex flex-col gap-gutter-xl">
          {/* Brand */}
          <div className="flex items-center justify-between px-gutter-sm pt-gutter-xs">
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="flex items-center gap-gutter-sm text-left"
            >
              <div className="w-8 h-8 rounded bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">desktop_windows</span>
              </div>
              <div className="flex flex-col">
                <span className="font-title text-title-md tracking-tight text-light-on-surface dark:text-dark-on-surface">
                  DESK OX
                </span>
                <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant">
                  v0.1.0
                </span>
              </div>
            </button>
          </div>

          {/* Primary Nav */}
          <nav aria-label="Main navigation" className="flex flex-col gap-gutter-xs">
            {navOrder.map((id) => {
              const meta = ROUTE_META[id];
              const isActive = activeRoute === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onNavigate(id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex items-center justify-between gap-gutter-sm px-gutter-sm py-gutter-sm rounded text-left transition-colors duration-state-change ease-state-change ${
                    isActive
                      ? 'bg-light-primary-container/80 dark:bg-dark-primary-container/70 text-light-on-primary-container dark:text-dark-on-primary-container'
                      : 'text-light-on-surface-variant dark:text-dark-on-surface-variant hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
                  }`}
                >
                  <span className="flex items-center gap-gutter-sm min-w-0">
                    <span className="material-symbols-outlined text-[18px] shrink-0" aria-hidden="true">
                      {meta.icon}
                    </span>
                    <span className="font-label text-label-lg whitespace-nowrap truncate">{meta.label}</span>
                  </span>
                  {id === 'devices' && badgeCount > 0 && (
                    <span
                      role="status"
                      className={`inline-flex items-center justify-center min-w-[20px] h-5 px-gutter-xs rounded-full ${
                        pendingCount > 0
                          ? 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
                          : 'bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-on-surface dark:text-dark-on-surface'
                      }`}
                    >
                      <span className="font-label text-label-sm tabular-nums">{badgeCount}</span>
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="flex flex-col gap-gutter-sm pt-gutter-md border-t border-light-outline-variant/50 dark:border-dark-outline-variant/50">
          <button
            type="button"
            onClick={() => onNavigate('devices')}
            className="flex items-center justify-between px-gutter-xs text-left hover:opacity-80 transition-opacity"
          >
            <div className="flex items-center gap-gutter-sm min-w-0">
              <span
                role="status"
                aria-label={connectedDeviceName ? 'Active link' : 'Standby'}
                className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                  connectedDeviceName && serviceStatus === 'online'
                    ? 'bg-light-success dark:bg-dark-success'
                    : serviceStatus === 'offline'
                      ? 'bg-light-error dark:bg-dark-error'
                      : 'bg-light-outline dark:bg-dark-outline'
                }`}
              />
              <span className="font-body text-body-sm text-light-on-surface dark:text-dark-on-surface truncate">
                {connectedDeviceName ?? (serviceStatus === 'offline' ? 'Service offline' : 'No device')}
              </span>
            </div>
            <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant shrink-0">
              {connectedDeviceName ? 'Wi-Fi' : '—'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="w-full flex items-center justify-between px-gutter-sm py-gutter-xs rounded bg-light-surface-container/80 dark:bg-dark-surface-container/80 hover:bg-light-surface-container-high dark:hover:bg-dark-surface-container-high text-light-on-surface-variant dark:text-dark-on-surface-variant transition-colors duration-state-change ease-state-change"
          >
            <span className="font-label text-label-sm">
              {isDark ? 'Light theme' : 'Dark theme'}
            </span>
            <span className="material-symbols-outlined text-[16px]" aria-hidden="true">contrast</span>
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Windows 11 Utility Top Bar */}
        <header className="h-12 px-5 md:px-page-margin border-b border-light-outline-variant/50 dark:border-dark-outline-variant/50 bg-light-surface/80 dark:bg-dark-surface/80 backdrop-blur-md flex items-center justify-between gap-4 shrink-0 sticky top-0 z-10">
          <div className="flex items-center gap-gutter-sm min-w-0">
            <span className="font-label text-label-lg text-light-on-surface dark:text-dark-on-surface whitespace-nowrap">
              {activeMeta.label}
            </span>
            <span className="text-light-outline-variant dark:text-dark-outline-variant hidden sm:inline" aria-hidden="true">
              /
            </span>
            <span className="font-body text-body-sm text-light-on-surface-variant dark:text-dark-on-surface-variant truncate hidden sm:inline">
              {activeMeta.crumb}
            </span>
          </div>

          <div className="flex items-center gap-gutter-md shrink-0">
            {hostAddress && (
              <span className="font-mono text-mono-sm text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums hidden sm:inline">
                {hostAddress}
              </span>
            )}
            <div className="flex items-center gap-gutter-xs text-light-on-surface-variant dark:text-dark-on-surface-variant">
              <button
                type="button"
                onClick={onToggleTheme}
                aria-label="Toggle theme"
                title="Switch theme"
                className="md:hidden p-1 rounded hover:bg-light-surface-container dark:hover:bg-dark-surface-container"
              >
                <span className="material-symbols-outlined text-[16px]" aria-hidden="true">contrast</span>
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit full screen' : 'Toggle full screen'}
                title={isFullscreen ? 'Exit full screen' : 'Full screen'}
                className="p-1 rounded hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors"
              >
                <span className="material-symbols-outlined text-[15px]" aria-hidden="true">
                  {isFullscreen ? 'fullscreen_exit' : 'crop_square'}
                </span>
              </button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main className="flex-1 p-5 md:p-page-margin max-w-[1040px] w-full mx-auto flex flex-col gap-gutter-xl pb-20 md:pb-page-margin">
          {children}
        </main>

        {/* Mobile Bottom Nav */}
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 h-14 border-t border-light-outline-variant/60 dark:border-dark-outline-variant/60 bg-light-surface-container-low/95 dark:bg-dark-surface-container-low/95 backdrop-blur-md flex items-center justify-around px-1 z-20"
        >
          {navOrder.map((id) => {
            const meta = ROUTE_META[id];
            const isActive = activeRoute === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onNavigate(id)}
                className={`flex flex-col items-center justify-center gap-0.5 min-w-[56px] py-1 rounded ${
                  isActive
                    ? 'text-light-primary dark:text-dark-primary'
                    : 'text-light-on-surface-variant dark:text-dark-on-surface-variant'
                }`}
              >
                <span className="material-symbols-outlined text-[18px]" aria-hidden="true">{meta.icon}</span>
                <span className="font-label text-[11px] whitespace-nowrap">{meta.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}

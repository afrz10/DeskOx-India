import React, { useEffect, useState } from 'react';
import type { HostSnapshot } from '../service/src/types';
import { CompanionView } from './components/CompanionView';
import { ConnectionView } from './components/ConnectionView';
import { DevicesView } from './components/DevicesView';
import { DisplayView } from './components/DisplayView';
import { HomeView } from './components/HomeView';
import { SettingsView } from './components/SettingsView';
import { ShellLayout, type NavRoute } from './components/ShellLayout';
import { subscribeHostEvents, type HostConnectionStatus } from './lib/hostClient';

function isCompanionPath(): boolean {
  return window.location.pathname.startsWith('/companion');
}

function readInitialDark(): boolean {
  try {
    return localStorage.getItem('deskox-theme') === 'dark';
  } catch {
    return false;
  }
}

export default function App() {
  const [companionMode, setCompanionMode] = useState<boolean>(() => isCompanionPath());
  const [route, setRoute] = useState<NavRoute>('dashboard');
  const [serviceStatus, setServiceStatus] = useState<HostConnectionStatus>('connecting');
  const [snapshot, setSnapshot] = useState<HostSnapshot | null>(null);
  const [isDark, setIsDark] = useState<boolean>(() => readInitialDark());

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('deskox-theme', isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage error
    }
  }, [isDark]);

  useEffect(() => {
    const onPopState = () => setCompanionMode(isCompanionPath());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (companionMode) return;
    return subscribeHostEvents({
      onStatus: setServiceStatus,
      onSnapshot: setSnapshot,
      onLog: (entry) => {
        setSnapshot((prev) => {
          if (!prev) return prev;
          if (prev.logs.some((l) => l.id === entry.id)) return prev;
          return { ...prev, logs: [...prev.logs.slice(-299), entry] };
        });
      },
      onMessage: (message) => {
        setSnapshot((prev) => {
          if (!prev) return prev;
          if (prev.messages.some((m) => m.id === message.id)) return prev;
          return { ...prev, messages: [...prev.messages.slice(-119), message] };
        });
      },
    });
  }, [companionMode]);

  const openCompanion = () => {
    window.history.pushState({}, '', '/companion');
    setCompanionMode(true);
  };

  const backToHost = () => {
    window.history.pushState({}, '', '/');
    setCompanionMode(false);
  };

  if (companionMode) {
    return (
      <CompanionView
        onBackToHost={backToHost}
        isDark={isDark}
        onToggleTheme={() => setIsDark((d) => !d)}
      />
    );
  }

  const connectedDevice = snapshot?.devices.find((d) => d.state === 'connected') ?? null;
  const primaryIface = snapshot?.networkInterfaces.find((i) => i.family === 'IPv4')?.address ?? null;

  return (
    <ShellLayout
      activeRoute={route}
      onNavigate={setRoute}
      serviceStatus={serviceStatus}
      connectedDeviceName={connectedDevice?.deviceName ?? null}
      pairedCount={snapshot?.devices.length ?? 0}
      pendingCount={snapshot?.pendingPairings.length ?? 0}
      hostAddress={primaryIface ?? snapshot?.hostFingerprint ?? null}
      isDark={isDark}
      onToggleTheme={() => setIsDark((d) => !d)}
    >
      {route === 'dashboard' && (
        <HomeView
          snapshot={snapshot}
          serviceStatus={serviceStatus}
          onNavigate={setRoute}
          onOpenCompanion={openCompanion}
        />
      )}
      {route === 'devices' && (
        <DevicesView
          snapshot={snapshot}
          onOpenCompanion={openCompanion}
          onGoDisplay={() => setRoute('display')}
        />
      )}
      {route === 'display' && <DisplayView onGoDevices={() => setRoute('devices')} />}
      {route === 'connection' && <ConnectionView snapshot={snapshot} />}
      {route === 'settings' && (
        <SettingsView snapshot={snapshot} isDark={isDark} onSetTheme={setIsDark} />
      )}
    </ShellLayout>
  );
}

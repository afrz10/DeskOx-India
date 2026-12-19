import type {
  HostMessage,
  HostServerEvent,
  HostSnapshot,
  LogEntry,
  PairingSessionInfo,
  ServiceSettings,
} from '../../service/src/types';

export type HostConnectionStatus = 'connecting' | 'online' | 'offline';

function getApiBase(): string {
  // When running inside Electron shell, allow configuring local service URL cleanly
  const win = window as unknown as { deskOx?: { serviceHttpUrl?: string } };
  if (win.deskOx?.serviceHttpUrl) {
    return win.deskOx.serviceHttpUrl;
  }
  return '';
}

function getHostWsUrl(): string {
  const base = getApiBase();
  if (base) {
    const parsed = new URL(base);
    return `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}/ws/host`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/host`;
}

export function subscribeHostEvents(callbacks: {
  onStatus: (status: HostConnectionStatus) => void;
  onSnapshot: (snapshot: HostSnapshot) => void;
  onLog: (entry: LogEntry) => void;
  onMessage: (message: HostMessage) => void;
}): () => void {
  let disposed = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const connect = () => {
    if (disposed) return;
    callbacks.onStatus('connecting');
    try {
      ws = new WebSocket(getHostWsUrl());
    } catch {
      callbacks.onStatus('offline');
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      if (disposed) return;
      attempt = 0;
      callbacks.onStatus('online');
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data)) as HostServerEvent;
        if (data.type === 'snapshot') callbacks.onSnapshot(data.payload);
        else if (data.type === 'log') callbacks.onLog(data.payload);
        else if (data.type === 'message') callbacks.onMessage(data.payload);
      } catch {
        // Ignore malformed frame
      }
    };

    ws.onclose = () => {
      if (disposed) return;
      callbacks.onStatus('offline');
      scheduleReconnect();
    };

    ws.onerror = () => {
      if (disposed) return;
      callbacks.onStatus('offline');
    };
  };

  const scheduleReconnect = () => {
    if (disposed || reconnectTimer) return;
    const delay = Math.min(1000 * Math.pow(1.6, attempt), 8000);
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  connect();

  return () => {
    disposed = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (ws) ws.close();
  };
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${getApiBase()}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const hostApi = {
  fetchSnapshot: () => apiJson<HostSnapshot>('/api/host/snapshot'),
  startPairing: () => apiJson<PairingSessionInfo>('/api/host/pairing/start', { method: 'POST' }),
  cancelPairing: () => apiJson<{ ok: boolean }>('/api/host/pairing/cancel', { method: 'POST' }),
  fetchPairingQr: () =>
    apiJson<{ companionUrl: string; qrDataUrl: string; qrPayload: string }>('/api/host/pairing/qr'),
  approvePairing: (requestId: string) =>
    apiJson<{ ok: boolean; error?: string }>(`/api/host/pairing/${encodeURIComponent(requestId)}/approve`, {
      method: 'POST',
    }),
  rejectPairing: (requestId: string, reason?: string) =>
    apiJson<{ ok: boolean; error?: string }>(`/api/host/pairing/${encodeURIComponent(requestId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  sendMessage: (deviceId: string, text: string) =>
    apiJson<{ ok: boolean; error?: string; message?: HostMessage }>(
      `/api/host/devices/${encodeURIComponent(deviceId)}/message`,
      { method: 'POST', body: JSON.stringify({ text }) },
    ),
  pingDevice: (deviceId: string) =>
    apiJson<{ ok: boolean; error?: string }>(`/api/host/devices/${encodeURIComponent(deviceId)}/ping`, {
      method: 'POST',
    }),
  disconnectDevice: (deviceId: string) =>
    apiJson<{ ok: boolean }>(`/api/host/devices/${encodeURIComponent(deviceId)}/disconnect`, {
      method: 'POST',
    }),
  forgetDevice: (deviceId: string) =>
    apiJson<{ ok: boolean }>(`/api/host/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' }),
  updateSettings: (patch: Partial<ServiceSettings>) =>
    apiJson<ServiceSettings>('/api/host/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  clearLogs: () => apiJson<{ ok: boolean }>('/api/host/logs/clear', { method: 'POST' }),
};

/**
 * Standalone headless Desk Ox Windows Background Service entry point.
 * Starts ONLY the connectivity service on localhost + LAN without launching the UI.
 */
import http from 'node:http';
import express from 'express';
import { DISCOVERY_PORT, startDiscoveryResponder } from './discovery.ts';
import { DeskOxService } from './service.ts';

function readArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function parsePort(raw: string | undefined, fallback: number, name: string): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid ${name}: "${raw}" (must be an integer 1..65535)`);
  }
  return parsed;
}

const PORT = parsePort(readArgValue('--port') ?? process.env.DESK_OX_PORT, 44700, 'TCP port');
const DISCOVERY_UDP_PORT = parsePort(
  readArgValue('--discovery-port') ?? process.env.DESK_OX_DISCOVERY_PORT,
  DISCOVERY_PORT,
  'UDP discovery port',
);
const HOST = readArgValue('--bind') ?? process.env.DESK_OX_BIND ?? '0.0.0.0';
const DATA_DIR = readArgValue('--data-dir') ?? process.env.DESK_OX_DATA_DIR;
const HEARTBEAT_INTERVAL_MS = process.env.DESK_OX_HEARTBEAT_INTERVAL_MS
  ? Number(process.env.DESK_OX_HEARTBEAT_INTERVAL_MS)
  : undefined;
const HEARTBEAT_TIMEOUT_MS = process.env.DESK_OX_HEARTBEAT_TIMEOUT_MS
  ? Number(process.env.DESK_OX_HEARTBEAT_TIMEOUT_MS)
  : undefined;

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

const app = express();
app.use(express.json({ limit: '32kb' }));

const service = new DeskOxService({
  listenPort: PORT,
  dataDir: DATA_DIR,
  heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
  heartbeatTimeoutMs: HEARTBEAT_TIMEOUT_MS,
});

const discovery = startDiscoveryResponder({
  hostId: service.identity.deviceId,
  getHostName: () => service.getSnapshot().hostName,
  hostFingerprint: service.identity.fingerprint,
  wsPort: PORT,
  discoveryPort: DISCOVERY_UDP_PORT,
  logger: service.logger,
});

// Public health check for diagnostics and Windows service monitoring
app.get('/api/health', (_req, res) => {
  const snap = service.getSnapshot();
  const lanAddresses = snap.networkInterfaces
    .filter((i) => i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);

  res.json({
    ok: true,
    protocol: snap.protocol,
    hostId: snap.hostId,
    hostName: snap.hostName,
    listenPort: snap.listenPort,
    discoveryActive: discovery.isListening(),
    discoveryPort: discovery.port,
    lanAddresses,
    connectedDevices: snap.devices.filter((d) => d.state === 'connected').length,
    uptimeMs: Math.max(0, Date.now() - Date.parse(snap.serviceStartedAt)),
  });
});

// Public discovery endpoint for LAN companion devices
app.get('/api/discovery', (_req, res) => {
  const snap = service.getSnapshot();
  res.json({
    protocol: snap.protocol,
    hostId: snap.hostId,
    hostName: snap.hostName,
    hostFingerprint: snap.hostFingerprint,
    wsPath: '/ws/device',
    listenPort: snap.listenPort,
  });
});

// Loopback-only host control plane guard
const requireLoopback: express.RequestHandler = (req, res, next) => {
  if (!isLoopback(req.socket.remoteAddress)) {
    res.status(403).json({ error: 'Host control API restricted to local machine' });
    return;
  }
  next();
};

app.get('/api/host/snapshot', requireLoopback, (_req, res) => res.json(service.getSnapshot()));
app.post('/api/host/pairing/start', requireLoopback, (_req, res) => res.json(service.startPairingSession()));
app.post('/api/host/pairing/cancel', requireLoopback, (_req, res) => {
  service.cancelPairingSession();
  res.json({ ok: true });
});
app.post('/api/host/pairing/:requestId/approve', requireLoopback, (req, res) => {
  const result = service.approvePairing(req.params.requestId);
  res.status(result.ok ? 200 : 404).json(result);
});
app.post('/api/host/pairing/:requestId/reject', requireLoopback, (req, res) => {
  const result = service.rejectPairing(req.params.requestId);
  res.status(result.ok ? 200 : 404).json(result);
});
app.post('/api/host/devices/:deviceId/message', requireLoopback, (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : '';
  const result = service.sendChatMessage(req.params.deviceId, text);
  res.status(result.ok ? 200 : 400).json(result);
});
app.post('/api/host/devices/:deviceId/ping', requireLoopback, (req, res) => {
  const result = service.pingDevice(req.params.deviceId);
  res.status(result.ok ? 200 : 400).json(result);
});
app.post('/api/host/devices/:deviceId/disconnect', requireLoopback, (req, res) => {
  res.json(service.disconnectDevice(req.params.deviceId));
});
app.delete('/api/host/devices/:deviceId', requireLoopback, (req, res) => {
  res.json(service.forgetDevice(req.params.deviceId));
});
app.patch('/api/host/settings', requireLoopback, (req, res) => {
  res.json(service.updateSettings(req.body ?? {}));
});
app.post('/api/host/logs/clear', requireLoopback, (_req, res) => {
  service.clearLogs();
  res.json({ ok: true });
});

const server = http.createServer(app);

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
  if (url.pathname === '/ws/device') {
    service.deviceWss.handleUpgrade(req, socket, head, (ws) => {
      service.deviceWss.emit('connection', ws, req);
    });
    return;
  }
  if (url.pathname === '/ws/host') {
    if (!isLoopback(req.socket.remoteAddress)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    service.hostWss.handleUpgrade(req, socket, head, (ws) => {
      service.hostWss.emit('connection', ws, req);
    });
    return;
  }
  socket.destroy();
});

server.on('error', (err: NodeJS.ErrnoException) => {
  const hint =
    err.code === 'EADDRINUSE'
      ? `Port ${PORT} is already in use by another process.`
      : err.message;
  service.logger.error('service', 'listen_error', `Desk Ox failed to start on ${HOST}:${PORT}: ${hint}`, {
    code: err.code ?? 'unknown',
  });
  discovery.stop();
  service.shutdown();
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const lanIps = service
    .getSnapshot()
    .networkInterfaces.filter((i) => i.family === 'IPv4' && !i.internal)
    .map((i) => `ws://${i.address}:${PORT}/ws/device`);

  service.logger.info('service', 'listening', `Desk Ox background service listening on ${HOST}:${PORT}`, {
    discoveryPort: DISCOVERY_UDP_PORT,
    lanEndpoints: lanIps.length > 0 ? lanIps.join(', ') : 'none detected',
  });
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  discovery.stop();
  service.shutdown();
  const forceExit = setTimeout(() => process.exit(0), 2500);
  forceExit.unref?.();
  server.close(() => {
    clearTimeout(forceExit);
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

/**
 * Standalone headless Desk Ox Windows Background Service entry point.
 * Starts ONLY the connectivity service on localhost + LAN without launching the UI.
 */
import http from 'node:http';
import express from 'express';
import { startDiscoveryResponder } from './discovery.ts';
import { DeskOxService } from './service.ts';

const PORT = Number(process.env.DESK_OX_PORT ?? 44700);
const HOST = process.env.DESK_OX_BIND ?? '0.0.0.0';

function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

const app = express();
app.use(express.json({ limit: '32kb' }));

const service = new DeskOxService({ listenPort: PORT });
const discovery = startDiscoveryResponder({
  hostId: service.identity.deviceId,
  hostName: service.getSnapshot().hostName,
  hostFingerprint: service.identity.fingerprint,
  wsPort: PORT,
  logger: service.logger,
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

server.listen(PORT, HOST, () => {
  service.logger.info('service', 'listening', `Desk Ox background service listening on ${HOST}:${PORT}`);
});

const shutdown = () => {
  discovery.stop();
  service.shutdown();
  server.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

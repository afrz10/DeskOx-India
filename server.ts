import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import QRCode from 'qrcode';
import { createServer as createViteServer } from 'vite';
import { DeskOxService } from './service/src/service.ts';

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production' || fs.existsSync(path.resolve('dist/index.html'));

function isSameOrigin(req: express.Request | http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Direct navigation / native clients
  try {
    const originHost = new URL(origin).host;
    const forwardedHost = req.headers['x-forwarded-host'];
    const host =
      typeof forwardedHost === 'string' && forwardedHost.length > 0
        ? forwardedHost.split(',')[0].trim()
        : req.headers.host;
    return Boolean(host && originHost === host);
  } catch {
    return false;
  }
}

async function main() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));

  const service = new DeskOxService({ listenPort: PORT });

  const requireSameOrigin: express.RequestHandler = (req, res, next) => {
    if (!isSameOrigin(req)) {
      res.status(403).json({ error: 'Cross-origin host control request denied' });
      return;
    }
    next();
  };

  /* ---------- Public Companion Discovery Endpoint ---------- */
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

  /* ---------- Host Control Plane REST API ---------- */
  app.get('/api/host/snapshot', requireSameOrigin, (_req, res) => {
    res.json(service.getSnapshot());
  });

  app.post('/api/host/pairing/start', requireSameOrigin, (_req, res) => {
    res.json(service.startPairingSession());
  });

  app.post('/api/host/pairing/cancel', requireSameOrigin, (_req, res) => {
    service.cancelPairingSession();
    res.json({ ok: true });
  });

  app.get('/api/host/pairing/qr', requireSameOrigin, async (req, res) => {
    const snap = service.getSnapshot();
    if (!snap.pairingSession.active || !snap.pairingSession.pairingCode) {
      res.status(404).json({ error: 'No active pairing session' });
      return;
    }
    const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0] ?? req.protocol;
    const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0] ?? req.get('host') ?? `localhost:${PORT}`;
    const companionUrl = `${proto}://${host}/companion?code=${encodeURIComponent(snap.pairingSession.pairingCode)}&host=${encodeURIComponent(snap.hostName)}`;
    const qrPayload = JSON.stringify({
      type: 'deskox-pair-v1',
      url: companionUrl,
      wsUrl: `${proto === 'https' ? 'wss' : 'ws'}://${host}/ws/device`,
      hostId: snap.hostId,
      hostName: snap.hostName,
      fingerprint: snap.hostFingerprint,
      code: snap.pairingSession.pairingCode,
    });
    const qrDataUrl = await QRCode.toDataURL(qrPayload, {
      margin: 1,
      width: 240,
      color: { dark: '#0e1116', light: '#ffffff' },
    });
    res.json({ companionUrl, qrDataUrl, qrPayload });
  });

  app.post('/api/host/pairing/:requestId/approve', requireSameOrigin, (req, res) => {
    const id = String(req.params.requestId ?? '').slice(0, 64);
    const result = service.approvePairing(id);
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.post('/api/host/pairing/:requestId/reject', requireSameOrigin, (req, res) => {
    const id = String(req.params.requestId ?? '').slice(0, 64);
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 120) : undefined;
    const result = service.rejectPairing(id, reason);
    res.status(result.ok ? 200 : 404).json(result);
  });

  app.post('/api/host/devices/:deviceId/message', requireSameOrigin, (req, res) => {
    const deviceId = String(req.params.deviceId ?? '').slice(0, 64);
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    const result = service.sendChatMessage(deviceId, text);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/host/devices/:deviceId/ping', requireSameOrigin, (req, res) => {
    const deviceId = String(req.params.deviceId ?? '').slice(0, 64);
    const result = service.pingDevice(deviceId);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/host/devices/:deviceId/disconnect', requireSameOrigin, (req, res) => {
    const deviceId = String(req.params.deviceId ?? '').slice(0, 64);
    res.json(service.disconnectDevice(deviceId));
  });

  app.delete('/api/host/devices/:deviceId', requireSameOrigin, (req, res) => {
    const deviceId = String(req.params.deviceId ?? '').slice(0, 64);
    res.json(service.forgetDevice(deviceId));
  });

  app.patch('/api/host/settings', requireSameOrigin, (req, res) => {
    res.json(service.updateSettings(req.body ?? {}));
  });

  app.post('/api/host/logs/clear', requireSameOrigin, (_req, res) => {
    service.clearLogs();
    res.json({ ok: true });
  });

  const httpServer = http.createServer(app);

  // Attach real WebSocket servers to the HTTP server on port 3000
  httpServer.on('upgrade', (req, socket, head) => {
    const hostHeader = req.headers.host ?? `localhost:${PORT}`;
    const url = new URL(req.url ?? '/', `http://${hostHeader}`);

    if (url.pathname === '/ws/device') {
      service.deviceWss.handleUpgrade(req, socket, head, (ws) => {
        service.deviceWss.emit('connection', ws, req);
      });
      return;
    }

    if (url.pathname === '/ws/host') {
      if (!isSameOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      service.hostWss.handleUpgrade(req, socket, head, (ws) => {
        service.hostWss.emit('connection', ws, req);
      });
      return;
    }

    // Leave unknown upgrade paths alone (e.g., if Vite HMR ever used one)
  });

  if (isProduction) {
    const distDir = path.resolve('dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Desk Ox server listening on http://localhost:${PORT}`);
  });

  const shutdown = () => {
    service.shutdown();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start Desk Ox server:', err);
  process.exit(1);
});
